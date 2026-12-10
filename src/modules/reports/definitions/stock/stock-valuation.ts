import { Prisma } from '@prisma/client';
import type { ReportColumn, ReportDefinition, ReportResult } from '../../domain/report-definition';
import { formatDayPt } from '../../domain/report-time';
import { costAt, num, productConditions, reportCutoff, round, share } from '../report-sql';
import { currentBalancesSql, reconstructedBalancesSql } from './stock-at-date-sql';

interface Row {
  group_id: string;
  label: string;
  business_unit_name: string | null;
  sku: string | null;
  category_name: string | null;
  unit_code: string | null;
  product_count: number;
  point_count: number;
  quantity: number;
  value: number;
}

/**
 * Valorização do Stock (UC-S12): valor total por UN / ponto / categoria / produto numa data.
 * Hoje: saldos atuais × custo atual. Data passada: saldo reconstruído a partir dos movimentos
 * × custo em vigor nessa data (histórico de custos do produto).
 */
export const stockValuationReport: ReportDefinition = {
  key: 'stock-valuation',
  theme: 'STOCK',
  title: 'Valorização do Stock',
  description:
    'Valor total do stock por UN, ponto, categoria ou produto numa data. Hoje usa os saldos atuais; numa data passada o saldo é reconstruído a partir dos movimentos e valorizado ao custo em vigor nessa data.',
  filters: {
    date: 'optional',
    categories: true,
    products: true,
    groupBy: { options: ['STOCK_POINT', 'BUSINESS_UNIT', 'CATEGORY', 'PRODUCT'], default: 'STOCK_POINT' },
  },
  async run(ctx): Promise<ReportResult> {
    const { prisma, scope, filters, limit } = ctx;
    const { date, cutoff, isToday } = reportCutoff(ctx);
    const source = isToday ? currentBalancesSql(scope) : reconstructedBalancesSql(scope, cutoff);
    const unitCost = isToday ? Prisma.sql`p."costPrice"` : costAt(cutoff);

    const groupBy = filters.groupBy ?? 'STOCK_POINT';
    const group: Record<string, { id: Prisma.Sql; label: Prisma.Sql; extra: Prisma.Sql; by: Prisma.Sql }> = {
      STOCK_POINT: {
        id: Prisma.sql`sp.id::text`,
        label: Prisma.sql`sp.name`,
        extra: Prisma.sql`bu.name AS business_unit_name, NULL::text AS sku, NULL::text AS category_name, NULL::text AS unit_code`,
        by: Prisma.sql`sp.id, sp.name, bu.name`,
      },
      BUSINESS_UNIT: {
        id: Prisma.sql`bu.id::text`,
        label: Prisma.sql`bu.name`,
        extra: Prisma.sql`NULL::text AS business_unit_name, NULL::text AS sku, NULL::text AS category_name, NULL::text AS unit_code`,
        by: Prisma.sql`bu.id, bu.name`,
      },
      CATEGORY: {
        id: Prisma.sql`c.id::text`,
        label: Prisma.sql`c.name`,
        extra: Prisma.sql`NULL::text AS business_unit_name, NULL::text AS sku, NULL::text AS category_name, NULL::text AS unit_code`,
        by: Prisma.sql`c.id, c.name`,
      },
      PRODUCT: {
        id: Prisma.sql`p.id::text`,
        label: Prisma.sql`p.name`,
        extra: Prisma.sql`NULL::text AS business_unit_name, p.sku, c.name AS category_name, u.code AS unit_code`,
        by: Prisma.sql`p.id, p.name, p.sku, c.name, u.code`,
      },
    };
    const g = group[groupBy] ?? group.STOCK_POINT;

    const rows = await prisma.$queryRaw<Row[]>`
      WITH q AS (${source})
      SELECT ${g.id} AS group_id, ${g.label} AS label, ${g.extra},
             COUNT(DISTINCT p.id) FILTER (WHERE q.quantity > 0)::int AS product_count,
             COUNT(DISTINCT sp.id)::int AS point_count,
             SUM(q.quantity)::float8 AS quantity,
             SUM(q.quantity * ${unitCost})::float8 AS value
      FROM q
      JOIN products p ON p.id = q."productId"
      JOIN categories c ON c.id = p."categoryId"
      JOIN units_of_measure u ON u.id = p."unitOfMeasureId"
      JOIN stock_points sp ON sp.id = q."stockPointId"
      JOIN business_units bu ON bu.id = sp."businessUnitId"
      WHERE q.quantity <> 0 ${productConditions(filters)}
      GROUP BY ${g.by}
      ORDER BY value DESC NULLS LAST, label`;

    const total = rows.reduce((s, r) => s + num(r.value), 0);
    const out = rows.slice(0, limit).map((r) => ({
      groupId: r.group_id,
      label: r.label,
      businessUnitName: r.business_unit_name,
      sku: r.sku,
      categoryName: r.category_name,
      unitCode: r.unit_code,
      productCount: r.product_count,
      pointCount: r.point_count,
      quantity: round(num(r.quantity), 3),
      value: round(num(r.value)),
      share: share(num(r.value), total),
    }));

    const labelColumn: Record<string, ReportColumn[]> = {
      STOCK_POINT: [
        { key: 'businessUnitName', label: 'UN', width: 1.5 },
        { key: 'label', label: 'Ponto de stock', width: 2.5 },
      ],
      BUSINESS_UNIT: [{ key: 'label', label: 'Unidade de Negócio', width: 3 }],
      CATEGORY: [{ key: 'label', label: 'Categoria', width: 3 }],
      PRODUCT: [
        { key: 'sku', label: 'SKU', width: 1 },
        { key: 'label', label: 'Produto', width: 3, link: '/stock/{groupId}' },
        { key: 'categoryName', label: 'Categoria', width: 1.6 },
        { key: 'unitCode', label: 'Un.', width: 0.6 },
      ],
    };
    const columns: ReportColumn[] = [
      ...(labelColumn[groupBy] ?? labelColumn.STOCK_POINT),
      ...(groupBy === 'PRODUCT'
        ? [{ key: 'pointCount', label: 'Pontos', type: 'integer' as const }]
        : [{ key: 'productCount', label: 'Produtos com stock', type: 'integer' as const }]),
      { key: 'quantity', label: 'Quantidade', type: 'number', total: 'sum' },
      { key: 'value', label: 'Valor', type: 'money', total: 'sum' },
      { key: 'share', label: '% do valor', type: 'percent', total: 'sum' },
    ];

    return {
      columns,
      rows: out,
      totals: {
        quantity: round(rows.reduce((s, r) => s + num(r.quantity), 0), 3),
        value: round(total),
        share: rows.length ? 100 : 0,
      },
      kpis: [
        { label: `Valor do stock em ${formatDayPt(date)}`, value: round(total), type: 'money' },
        { label: groupBy === 'PRODUCT' ? 'Produtos' : 'Grupos', value: rows.length, type: 'integer' },
      ],
      chart: {
        type: groupBy === 'BUSINESS_UNIT' ? 'pie' : 'bar',
        x: 'label',
        series: [{ key: 'value', label: 'Valor' }],
        limit: 15,
      },
      notes: [
        isToday
          ? 'Valorização com os saldos atuais × custo atual do produto.'
          : `Saldo reconstruído a partir dos movimentos registados até ao fim de ${formatDayPt(date)} (${scope.timeZone}), valorizado ao custo em vigor nessa data.`,
      ],
    };
  },
};
