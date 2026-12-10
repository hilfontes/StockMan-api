import { Prisma } from '@prisma/client';
import type { ReportColumn, ReportDefinition, ReportResult } from '../../domain/report-definition';
import { ADJUSTMENT_REASON_LABELS, localTime, num, pointIds, productConditions, reportPeriod, round } from '../report-sql';

interface Row {
  reason: string;
  group_id: string;
  group_label: string;
  group_extra: string | null;
  documents: number;
  lines: number;
  qty_out: number;
  qty_in: number;
  value_out: number;
  value_in: number;
}

/**
 * Quebras e Ajustes por Motivo (UC-S12): quantidade e valor dos ajustes aprovados (UC-S09) por
 * motivo e ponto (ou por produto / mês), a partir das linhas dos ajustes aprovados no período.
 */
export const movementsAdjustmentsReport: ReportDefinition = {
  key: 'movements-adjustments',
  theme: 'MOVEMENTS',
  title: 'Quebras e Ajustes por Motivo',
  description:
    'Quantidade e valor (quantidade × custo unitário da linha) dos ajustes aprovados no período, por motivo e ponto de stock. Saídas = quebras/perdas; entradas = correções positivas.',
  filters: {
    period: 'required',
    defaultPeriodDays: 30,
    categories: true,
    products: true,
    groupBy: { options: ['REASON', 'STOCK_POINT', 'PRODUCT', 'MONTH'], default: 'REASON' },
  },
  async run(ctx): Promise<ReportResult> {
    const { prisma, scope, filters, limit } = ctx;
    const { start, end } = reportPeriod(ctx);
    const groupBy = filters.groupBy ?? 'REASON';
    const month = Prisma.sql`to_char(${localTime(Prisma.sql`a."approvedAt"`, scope.timeZone)}, 'YYYY-MM')`;
    const groups: Record<string, { id: Prisma.Sql; label: Prisma.Sql; extra: Prisma.Sql }> = {
      REASON: { id: Prisma.sql`sp.id::text`, label: Prisma.sql`sp.name`, extra: Prisma.sql`bu.name` },
      STOCK_POINT: { id: Prisma.sql`sp.id::text`, label: Prisma.sql`sp.name`, extra: Prisma.sql`bu.name` },
      PRODUCT: { id: Prisma.sql`p.id::text`, label: Prisma.sql`p.name`, extra: Prisma.sql`p.sku` },
      MONTH: { id: month, label: month, extra: Prisma.sql`NULL::text` },
    };
    const g = groups[groupBy] ?? groups.REASON;

    const raw = await prisma.$queryRaw<Row[]>`
      SELECT a.reason::text AS reason, ${g.id} AS group_id, ${g.label} AS group_label, ${g.extra} AS group_extra,
             COUNT(DISTINCT a.id)::int AS documents, COUNT(*)::int AS lines,
             COALESCE(SUM(l.quantity) FILTER (WHERE a.direction = 'OUT'), 0)::float8 AS qty_out,
             COALESCE(SUM(l.quantity) FILTER (WHERE a.direction = 'IN'), 0)::float8 AS qty_in,
             COALESCE(SUM(l.quantity * l."unitCost") FILTER (WHERE a.direction = 'OUT'), 0)::float8 AS value_out,
             COALESCE(SUM(l.quantity * l."unitCost") FILTER (WHERE a.direction = 'IN'), 0)::float8 AS value_in
      FROM adjustments a
      JOIN adjustment_lines l ON l."adjustmentId" = a.id
      JOIN products p ON p.id = l."productId"
      JOIN stock_points sp ON sp.id = a."stockPointId"
      JOIN business_units bu ON bu.id = sp."businessUnitId"
      WHERE a."organizationId" = ${scope.organizationId}::uuid AND a."stockPointId" = ANY(${pointIds(scope)})
        AND a.status = 'APPROVED' AND a."approvedAt" >= ${start} AND a."approvedAt" < ${end}
        ${productConditions(filters)}
      GROUP BY 1, 2, 3, 4
      ORDER BY ${groupBy === 'REASON' ? Prisma.sql`1, 3` : groupBy === 'MONTH' ? Prisma.sql`2, 1` : Prisma.sql`3, 1`}
      LIMIT ${limit}`;

    const rows = raw.map((r) => ({
      reason: r.reason,
      reasonLabel: ADJUSTMENT_REASON_LABELS[r.reason] ?? r.reason,
      groupId: r.group_id,
      group: r.group_label,
      groupExtra: r.group_extra,
      documents: r.documents,
      lines: r.lines,
      quantityOut: round(num(r.qty_out), 3),
      quantityIn: round(num(r.qty_in), 3),
      valueOut: round(num(r.value_out)),
      valueIn: round(num(r.value_in)),
      netValue: round(num(r.value_in) - num(r.value_out)),
    }));
    const sum = (k: 'valueOut' | 'valueIn') => round(rows.reduce((s, r) => s + r[k], 0));
    const documents = await prisma.adjustment.count({
      where: {
        organizationId: scope.organizationId,
        stockPointId: { in: scope.stockPointIds },
        status: 'APPROVED',
        approvedAt: { gte: start, lt: end },
        ...(filters.productIds?.length || filters.categoryIds?.length
          ? {
              lines: {
                some: {
                  ...(filters.productIds?.length ? { productId: { in: filters.productIds } } : {}),
                  ...(filters.categoryIds?.length ? { product: { categoryId: { in: filters.categoryIds } } } : {}),
                },
              },
            }
          : {}),
      },
    });

    const groupColumns: Record<string, ReportColumn[]> = {
      REASON: [
        { key: 'reasonLabel', label: 'Motivo', width: 1.6 },
        { key: 'groupExtra', label: 'UN', width: 1.3 },
        { key: 'group', label: 'Ponto de stock', width: 1.8 },
      ],
      STOCK_POINT: [
        { key: 'groupExtra', label: 'UN', width: 1.3 },
        { key: 'group', label: 'Ponto de stock', width: 1.8 },
        { key: 'reasonLabel', label: 'Motivo', width: 1.6 },
      ],
      PRODUCT: [
        { key: 'groupExtra', label: 'SKU', width: 1 },
        { key: 'group', label: 'Produto', width: 2.4, link: '/stock/{groupId}' },
        { key: 'reasonLabel', label: 'Motivo', width: 1.6 },
      ],
      MONTH: [
        { key: 'group', label: 'Mês', width: 1 },
        { key: 'reasonLabel', label: 'Motivo', width: 1.6 },
      ],
    };

    return {
      columns: [
        ...(groupColumns[groupBy] ?? groupColumns.REASON),
        { key: 'documents', label: 'Ajustes', type: 'integer' },
        { key: 'lines', label: 'Linhas', type: 'integer', total: 'sum' },
        { key: 'quantityOut', label: 'Qtd. saída', type: 'number', total: 'sum' },
        { key: 'quantityIn', label: 'Qtd. entrada', type: 'number', total: 'sum' },
        { key: 'valueOut', label: 'Valor saídas (perdas)', type: 'money', total: 'sum' },
        { key: 'valueIn', label: 'Valor entradas', type: 'money', total: 'sum' },
        { key: 'netValue', label: 'Valor líquido', type: 'money', total: 'sum' },
      ],
      rows,
      kpis: [
        { label: 'Ajustes aprovados', value: documents, type: 'integer' },
        { label: 'Valor das perdas', value: sum('valueOut'), type: 'money' },
        { label: 'Valor das entradas', value: sum('valueIn'), type: 'money' },
        { label: 'Valor líquido', value: round(sum('valueIn') - sum('valueOut')), type: 'money' },
      ],
      chart: {
        type: 'stacked-bar',
        x: groupBy === 'REASON' ? 'reasonLabel' : 'group',
        series: [
          { key: 'valueOut', label: 'Perdas' },
          { key: 'valueIn', label: 'Entradas' },
        ],
        limit: 20,
      },
      matrix:
        groupBy === 'REASON' || groupBy === 'STOCK_POINT'
          ? { rowKey: 'reasonLabel', rowLabel: 'Motivo', rowIdKey: 'reason', columnKey: 'group', columnIdKey: 'groupId', valueKey: 'valueOut', valueType: 'money' }
          : undefined,
      notes: [
        'Inclui apenas ajustes aprovados (UC-S09), pela data de aprovação. Os ajustes de inventário constam do relatório "Diferenças de Inventário". Matriz: valor das perdas por motivo e ponto.',
      ],
    };
  },
};
