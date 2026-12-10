import { Prisma } from '@prisma/client';
import type { ReportColumn, ReportDefinition, ReportResult } from '../../domain/report-definition';
import { num, pointIds, productConditions, reportPeriod, round, signedQty } from '../report-sql';

/**
 * Índice de rotação e cobertura média (função pura):
 *   stock médio = (stock inicial + stock final) / 2
 *   rotação     = saídas do período / stock médio
 *   rotação anualizada = rotação × 365 / dias do período
 *   cobertura média (dias) = stock médio / (saídas / dias) = dias / rotação
 * Sem stock médio → rotação indefinida (null); sem saídas → cobertura indefinida (null).
 */
export function turnoverMetrics(input: { opening: number; closing: number; outflow: number; days: number }) {
  const average = (input.opening + input.closing) / 2;
  const turnover = average > 0 ? input.outflow / average : null;
  const coverage = input.outflow > 0 && average > 0 ? (average * input.days) / input.outflow : null;
  return {
    average,
    turnover: turnover === null ? null : round(turnover, 2),
    annualTurnover: turnover === null ? null : round((turnover * 365) / Math.max(1, input.days), 2),
    coverageDays: coverage === null ? null : round(coverage, 1),
  };
}

interface Row {
  group_id: string;
  label: string;
  extra: string | null;
  extra2: string | null;
  opening_qty: number;
  closing_qty: number;
  out_qty: number;
  opening_value: number;
  closing_value: number;
  out_value: number;
}

/** Rotação de Stock (UC-S12): índice de rotação e cobertura média por produto/categoria/ponto/UN. */
export const movementsTurnoverReport: ReportDefinition = {
  key: 'movements-turnover',
  theme: 'MOVEMENTS',
  title: 'Rotação de Stock',
  description:
    'Índice de rotação = saídas do período ÷ stock médio, com stock médio = (stock no início + stock no fim do período) ÷ 2, reconstruídos a partir dos movimentos. Cobertura média (dias) = stock médio ÷ (saídas ÷ dias do período). Saídas = todos os movimentos de saída exceto estornos. Por produto usa quantidades; nos agrupamentos usa valores ao custo atual do produto.',
  filters: {
    period: 'required',
    defaultPeriodDays: 90,
    categories: true,
    products: true,
    groupBy: { options: ['PRODUCT', 'CATEGORY', 'STOCK_POINT', 'BUSINESS_UNIT'], default: 'PRODUCT' },
  },
  async run(ctx): Promise<ReportResult> {
    const { prisma, scope, filters, limit } = ctx;
    const { start, end, days } = reportPeriod(ctx);
    const groupBy = filters.groupBy ?? 'PRODUCT';
    const groups: Record<string, { id: Prisma.Sql; label: Prisma.Sql; extra: Prisma.Sql; extra2: Prisma.Sql; by: Prisma.Sql }> = {
      PRODUCT: { id: Prisma.sql`p.id::text`, label: Prisma.sql`p.name`, extra: Prisma.sql`p.sku`, extra2: Prisma.sql`c.name`, by: Prisma.sql`p.id, p.name, p.sku, c.name` },
      CATEGORY: { id: Prisma.sql`c.id::text`, label: Prisma.sql`c.name`, extra: Prisma.sql`NULL::text`, extra2: Prisma.sql`NULL::text`, by: Prisma.sql`c.id, c.name` },
      STOCK_POINT: { id: Prisma.sql`sp.id::text`, label: Prisma.sql`sp.name`, extra: Prisma.sql`bu.name`, extra2: Prisma.sql`NULL::text`, by: Prisma.sql`sp.id, sp.name, bu.name` },
      BUSINESS_UNIT: { id: Prisma.sql`bu.id::text`, label: Prisma.sql`bu.name`, extra: Prisma.sql`NULL::text`, extra2: Prisma.sql`NULL::text`, by: Prisma.sql`bu.id, bu.name` },
    };
    const g = groups[groupBy] ?? groups.PRODUCT;

    const raw = await prisma.$queryRaw<Row[]>`
      WITH pairs AS (
        SELECT m."stockPointId", m."productId",
               COALESCE(SUM(${signedQty('m')}) FILTER (WHERE m."createdAt" < ${start}), 0) AS opening_qty,
               COALESCE(SUM(${signedQty('m')}), 0) AS closing_qty,
               COALESCE(SUM(m.quantity) FILTER (WHERE m."createdAt" >= ${start} AND m.direction = 'OUT' AND m.type <> 'REVERSAL'), 0) AS out_qty
        FROM stock_movements m
        WHERE m."organizationId" = ${scope.organizationId}::uuid AND m."stockPointId" = ANY(${pointIds(scope)})
          AND m."createdAt" < ${end}
        GROUP BY 1, 2
      )
      SELECT ${g.id} AS group_id, ${g.label} AS label, ${g.extra} AS extra, ${g.extra2} AS extra2,
             SUM(GREATEST(x.opening_qty, 0))::float8 AS opening_qty, SUM(GREATEST(x.closing_qty, 0))::float8 AS closing_qty,
             SUM(x.out_qty)::float8 AS out_qty,
             SUM(GREATEST(x.opening_qty, 0) * p."costPrice")::float8 AS opening_value,
             SUM(GREATEST(x.closing_qty, 0) * p."costPrice")::float8 AS closing_value,
             SUM(x.out_qty * p."costPrice")::float8 AS out_value
      FROM pairs x
      JOIN products p ON p.id = x."productId"
      JOIN categories c ON c.id = p."categoryId"
      JOIN stock_points sp ON sp.id = x."stockPointId"
      JOIN business_units bu ON bu.id = sp."businessUnitId"
      WHERE TRUE ${productConditions(filters)}
      GROUP BY ${g.by}
      HAVING SUM(x.out_qty) > 0 OR SUM(GREATEST(x.opening_qty, 0)) > 0 OR SUM(GREATEST(x.closing_qty, 0)) > 0
      ORDER BY out_value DESC, label
      LIMIT ${limit}`;

    const byProduct = groupBy === 'PRODUCT';
    const rows = raw.map((r) => {
      const opening = byProduct ? num(r.opening_qty) : num(r.opening_value);
      const closing = byProduct ? num(r.closing_qty) : num(r.closing_value);
      const outflow = byProduct ? num(r.out_qty) : num(r.out_value);
      const m = turnoverMetrics({ opening, closing, outflow, days });
      const averageValue = (num(r.opening_value) + num(r.closing_value)) / 2;
      return {
        groupId: r.group_id,
        label: r.label,
        extra: r.extra,
        extra2: r.extra2,
        openingQty: round(num(r.opening_qty), 3),
        closingQty: round(num(r.closing_qty), 3),
        averageQty: round((num(r.opening_qty) + num(r.closing_qty)) / 2, 3),
        outQty: round(num(r.out_qty), 3),
        averageValue: round(averageValue),
        outValue: round(num(r.out_value)),
        turnover: m.turnover,
        annualTurnover: m.annualTurnover,
        coverageDays: m.coverageDays,
      };
    });

    const totalAverage = rows.reduce((s, r) => s + r.averageValue, 0);
    const totalOut = rows.reduce((s, r) => s + r.outValue, 0);
    const overall = turnoverMetrics({ opening: totalAverage, closing: totalAverage, outflow: totalOut, days });

    const labelColumns: Record<string, ReportColumn[]> = {
      PRODUCT: [
        { key: 'extra', label: 'SKU', width: 1 },
        { key: 'label', label: 'Produto', width: 2.6, link: '/stock/{groupId}' },
        { key: 'extra2', label: 'Categoria', width: 1.5 },
      ],
      CATEGORY: [{ key: 'label', label: 'Categoria', width: 2.5 }],
      STOCK_POINT: [
        { key: 'extra', label: 'UN', width: 1.4 },
        { key: 'label', label: 'Ponto de stock', width: 2 },
      ],
      BUSINESS_UNIT: [{ key: 'label', label: 'Unidade de Negócio', width: 2.5 }],
    };
    const quantityColumns: ReportColumn[] = byProduct
      ? [
          { key: 'openingQty', label: 'Stock inicial', type: 'number' },
          { key: 'closingQty', label: 'Stock final', type: 'number' },
          { key: 'averageQty', label: 'Stock médio', type: 'number' },
          { key: 'outQty', label: 'Saídas', type: 'number' },
        ]
      : [];

    return {
      columns: [
        ...(labelColumns[groupBy] ?? labelColumns.PRODUCT),
        ...quantityColumns,
        { key: 'averageValue', label: 'Valor stock médio', type: 'money', total: 'sum' },
        { key: 'outValue', label: 'Valor saídas', type: 'money', total: 'sum' },
        { key: 'turnover', label: 'Rotação', type: 'number', decimals: 2 },
        { key: 'annualTurnover', label: 'Rotação anualizada', type: 'number', decimals: 2 },
        { key: 'coverageDays', label: 'Cobertura média (dias)', type: 'number', decimals: 1 },
      ],
      rows,
      totals: {
        averageValue: round(totalAverage),
        outValue: round(totalOut),
        turnover: overall.turnover,
        annualTurnover: overall.annualTurnover,
        coverageDays: overall.coverageDays,
      },
      kpis: [
        { label: 'Rotação global', value: overall.turnover ?? '—', type: overall.turnover === null ? 'text' : 'number' },
        { label: 'Rotação anualizada', value: overall.annualTurnover ?? '—', type: overall.annualTurnover === null ? 'text' : 'number' },
        { label: 'Cobertura média (dias)', value: overall.coverageDays ?? '—', type: overall.coverageDays === null ? 'text' : 'number' },
        { label: 'Dias do período', value: days, type: 'integer' },
      ],
      chart: { type: 'bar', x: 'label', series: [{ key: 'turnover', label: 'Rotação' }], limit: 15 },
      notes: [
        'Rotação = saídas ÷ stock médio; stock médio = (stock no início + stock no fim do período) ÷ 2 (saldos reconstruídos a partir dos movimentos; saldos negativos contam como zero).',
        'Cobertura média (dias) = stock médio ÷ (saídas ÷ dias do período). Valores ao custo atual do produto; por produto o índice usa quantidades.',
      ],
    };
  },
};
