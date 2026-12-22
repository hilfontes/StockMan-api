import { Prisma } from '@prisma/client';
import type { ReportColumn, ReportDefinition, ReportResult } from '../../domain/report-definition';
import { localTime, num, pointIds, productConditions, reportPeriod, round, share } from '../report-sql';

interface Row {
  group_id: string;
  group_label: string;
  group_extra: string | null;
  sales: number;
  quantity: number;
  net: number;
  tax: number;
  total: number;
  cost: number;
}

/** Vendas por Período (UC-S16): vendas registadas no StockMan (não anuladas), com IVA, custo e margem. */
export const salesByPeriodReport: ReportDefinition = {
  key: 'vendas-por-periodo',
  theme: 'MOVEMENTS',
  title: 'Vendas por Período',
  description:
    'Vendas registadas e não anuladas: número de vendas, quantidades, valor sem IVA, IVA, total, custo das mercadorias e margem, por ponto, categoria, produto ou mês.',
  permission: 'SELL',
  filters: {
    period: 'required',
    defaultPeriodDays: 30,
    categories: true,
    products: true,
    groupBy: { options: ['STOCK_POINT', 'CATEGORY', 'PRODUCT', 'MONTH'], default: 'STOCK_POINT' },
  },
  async run(ctx): Promise<ReportResult> {
    const { prisma, scope, filters, limit } = ctx;
    const { start, end } = reportPeriod(ctx);
    const groupBy = filters.groupBy ?? 'STOCK_POINT';
    const month = Prisma.sql`to_char(${localTime(Prisma.sql`s."createdAt"`, scope.timeZone)}, 'YYYY-MM')`;
    const groups: Record<string, { id: Prisma.Sql; label: Prisma.Sql; extra: Prisma.Sql }> = {
      STOCK_POINT: { id: Prisma.sql`sp.id::text`, label: Prisma.sql`sp.name`, extra: Prisma.sql`bu.name` },
      CATEGORY: { id: Prisma.sql`c.id::text`, label: Prisma.sql`c.name`, extra: Prisma.sql`NULL::text` },
      PRODUCT: { id: Prisma.sql`p.id::text`, label: Prisma.sql`p.name`, extra: Prisma.sql`p.sku` },
      MONTH: { id: month, label: month, extra: Prisma.sql`NULL::text` },
    };
    const g = groups[groupBy] ?? groups.STOCK_POINT;
    const where = Prisma.sql`s."organizationId" = ${scope.organizationId}::uuid AND s."stockPointId" = ANY(${pointIds(scope)})
        AND s."createdAt" >= ${start} AND s."createdAt" < ${end}`;

    const [raw, [cancelled]] = await Promise.all([
      prisma.$queryRaw<Row[]>`
        SELECT ${g.id} AS group_id, ${g.label} AS group_label, ${g.extra} AS group_extra,
               COUNT(DISTINCT s.id)::int AS sales,
               COALESCE(SUM(l.quantity), 0)::float8 AS quantity,
               COALESCE(SUM(l."netAmount"), 0)::float8 AS net,
               COALESCE(SUM(l."taxAmount"), 0)::float8 AS tax,
               COALESCE(SUM(l.total), 0)::float8 AS total,
               COALESCE(SUM(l.quantity * l."unitCost"), 0)::float8 AS cost
        FROM sales s
        JOIN sale_lines l ON l."saleId" = s.id
        JOIN products p ON p.id = l."productId"
        JOIN categories c ON c.id = p."categoryId"
        JOIN stock_points sp ON sp.id = s."stockPointId"
        JOIN business_units bu ON bu.id = sp."businessUnitId"
        WHERE ${where} AND s.status = 'ISSUED'
          ${productConditions(filters)}
        GROUP BY 1, 2, 3
        ORDER BY ${groupBy === 'MONTH' ? Prisma.sql`1` : Prisma.sql`total DESC`}
        LIMIT ${limit}`,
      prisma.$queryRaw<{ count: number; total: number }[]>`
        SELECT COUNT(*)::int AS count, COALESCE(SUM(s.total), 0)::float8 AS total
        FROM sales s WHERE ${where} AND s.status = 'CANCELLED'`,
    ]);

    const rows = raw.map((r) => {
      const margin = num(r.net) - num(r.cost);
      return {
        groupId: r.group_id,
        group: r.group_label,
        groupExtra: r.group_extra,
        sales: r.sales,
        quantity: round(num(r.quantity), 3),
        net: round(num(r.net)),
        tax: round(num(r.tax)),
        total: round(num(r.total)),
        cost: round(num(r.cost)),
        margin: round(margin),
        marginPct: share(margin, num(r.net)),
      };
    });
    const sum = (k: 'net' | 'tax' | 'total' | 'cost' | 'margin') => round(rows.reduce((s, r) => s + r[k], 0));
    // Uma venda com produtos de várias categorias conta em cada categoria: o total de vendas vem à parte.
    const [{ count: salesCount }] = await prisma.$queryRaw<{ count: number }[]>`
      SELECT COUNT(DISTINCT s.id)::int AS count
      FROM sales s JOIN sale_lines l ON l."saleId" = s.id JOIN products p ON p.id = l."productId"
      WHERE ${where} AND s.status = 'ISSUED' ${productConditions(filters)}`;

    const groupColumns: Record<string, ReportColumn[]> = {
      STOCK_POINT: [
        { key: 'groupExtra', label: 'UN', width: 1.4 },
        { key: 'group', label: 'Ponto de stock', width: 2 },
      ],
      CATEGORY: [{ key: 'group', label: 'Categoria', width: 2.4 }],
      PRODUCT: [
        { key: 'groupExtra', label: 'SKU', width: 1 },
        { key: 'group', label: 'Produto', width: 2.6, link: '/stock/{groupId}' },
      ],
      MONTH: [{ key: 'group', label: 'Mês', width: 1 }],
    };

    return {
      columns: [
        ...(groupColumns[groupBy] ?? groupColumns.STOCK_POINT),
        { key: 'sales', label: 'Vendas', type: 'integer' },
        { key: 'quantity', label: 'Quantidade', type: 'number', total: 'sum' },
        { key: 'net', label: 'Valor sem IVA', type: 'money', total: 'sum' },
        { key: 'tax', label: 'IVA', type: 'money', total: 'sum' },
        { key: 'total', label: 'Total', type: 'money', total: 'sum' },
        { key: 'cost', label: 'Custo', type: 'money', total: 'sum' },
        { key: 'margin', label: 'Margem', type: 'money', total: 'sum' },
        { key: 'marginPct', label: 'Margem (%)', type: 'percent', decimals: 1 },
      ],
      rows,
      totals: {
        sales: salesCount,
        quantity: round(rows.reduce((s, r) => s + r.quantity, 0), 3),
        net: sum('net'),
        tax: sum('tax'),
        total: sum('total'),
        cost: sum('cost'),
        margin: sum('margin'),
        marginPct: share(sum('margin'), sum('net')),
      },
      kpis: [
        { label: 'Vendas', value: salesCount, type: 'integer' },
        { label: 'Total vendido (com IVA)', value: sum('total'), type: 'money' },
        { label: 'IVA', value: sum('tax'), type: 'money' },
        { label: 'Margem', value: sum('margin'), type: 'money' },
        { label: 'Vendas anuladas', value: cancelled?.count ?? 0, type: 'integer' },
      ],
      chart: {
        type: groupBy === 'MONTH' ? 'line' : 'bar',
        x: 'group',
        series: [
          { key: 'total', label: 'Total' },
          { key: 'margin', label: 'Margem' },
        ],
        limit: 20,
      },
      notes: [
        'Só vendas registadas no StockMan e não anuladas. Não substitui a faturação do programa certificado.',
        'Margem = valor sem IVA − custo das mercadorias (custo do produto no momento da venda).',
      ],
    };
  },
};
