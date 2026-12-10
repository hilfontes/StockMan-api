import { Prisma } from '@prisma/client';
import type { ReportColumn, ReportDefinition, ReportResult } from '../../domain/report-definition';
import { localTime, MOVEMENT_TYPE_LABELS, num, pointIds, productConditions, reportPeriod, round } from '../report-sql';

interface Row {
  group_id: string;
  group_label: string;
  group_extra: string | null;
  type: string;
  movements: number;
  qty_in: number;
  qty_out: number;
  value_in: number;
  value_out: number;
}

/** Entradas e Saídas por Período (UC-S12): totais por tipo de movimento e ponto (ou outro agrupamento). */
export const movementsSummaryReport: ReportDefinition = {
  key: 'movements-summary',
  theme: 'MOVEMENTS',
  title: 'Entradas e Saídas por Período',
  description:
    'Número de movimentos, quantidades e valores (quantidade × custo unitário do movimento) de entradas e saídas por tipo de movimento, agrupados por ponto, UN, categoria, produto ou mês.',
  filters: {
    period: 'required',
    defaultPeriodDays: 30,
    categories: true,
    products: true,
    groupBy: { options: ['STOCK_POINT', 'BUSINESS_UNIT', 'CATEGORY', 'PRODUCT', 'MONTH'], default: 'STOCK_POINT' },
  },
  async run(ctx): Promise<ReportResult> {
    const { prisma, scope, filters, limit } = ctx;
    const { start, end } = reportPeriod(ctx);
    const groupBy = filters.groupBy ?? 'STOCK_POINT';
    const month = Prisma.sql`to_char(${localTime(Prisma.sql`m."createdAt"`, scope.timeZone)}, 'YYYY-MM')`;
    const groups: Record<string, { id: Prisma.Sql; label: Prisma.Sql; extra: Prisma.Sql }> = {
      STOCK_POINT: { id: Prisma.sql`sp.id::text`, label: Prisma.sql`sp.name`, extra: Prisma.sql`bu.name` },
      BUSINESS_UNIT: { id: Prisma.sql`bu.id::text`, label: Prisma.sql`bu.name`, extra: Prisma.sql`NULL::text` },
      CATEGORY: { id: Prisma.sql`c.id::text`, label: Prisma.sql`c.name`, extra: Prisma.sql`NULL::text` },
      PRODUCT: { id: Prisma.sql`p.id::text`, label: Prisma.sql`p.name`, extra: Prisma.sql`p.sku` },
      MONTH: { id: month, label: month, extra: Prisma.sql`NULL::text` },
    };
    const g = groups[groupBy] ?? groups.STOCK_POINT;

    const raw = await prisma.$queryRaw<Row[]>`
      SELECT ${g.id} AS group_id, ${g.label} AS group_label, ${g.extra} AS group_extra, m.type::text AS type,
             COUNT(*)::int AS movements,
             COALESCE(SUM(m.quantity) FILTER (WHERE m.direction = 'IN'), 0)::float8 AS qty_in,
             COALESCE(SUM(m.quantity) FILTER (WHERE m.direction = 'OUT'), 0)::float8 AS qty_out,
             COALESCE(SUM(m.quantity * m."unitCost") FILTER (WHERE m.direction = 'IN'), 0)::float8 AS value_in,
             COALESCE(SUM(m.quantity * m."unitCost") FILTER (WHERE m.direction = 'OUT'), 0)::float8 AS value_out
      FROM stock_movements m
      JOIN products p ON p.id = m."productId"
      JOIN categories c ON c.id = p."categoryId"
      JOIN stock_points sp ON sp.id = m."stockPointId"
      JOIN business_units bu ON bu.id = sp."businessUnitId"
      WHERE m."organizationId" = ${scope.organizationId}::uuid AND m."stockPointId" = ANY(${pointIds(scope)})
        AND m."createdAt" >= ${start} AND m."createdAt" < ${end}
        ${productConditions(filters)}
      GROUP BY 1, 2, 3, 4
      ORDER BY ${groupBy === 'MONTH' ? Prisma.sql`1` : Prisma.sql`2`}, 4
      LIMIT ${limit}`;

    const rows = raw.map((r) => ({
      groupId: r.group_id,
      group: r.group_label,
      groupExtra: r.group_extra,
      type: r.type,
      typeLabel: MOVEMENT_TYPE_LABELS[r.type] ?? r.type,
      movements: r.movements,
      quantityIn: round(num(r.qty_in), 3),
      quantityOut: round(num(r.qty_out), 3),
      valueIn: round(num(r.value_in)),
      valueOut: round(num(r.value_out)),
      netValue: round(num(r.value_in) - num(r.value_out)),
    }));
    const sum = (k: 'valueIn' | 'valueOut' | 'movements') => rows.reduce((s, r) => s + r[k], 0);

    const groupColumns: Record<string, ReportColumn[]> = {
      STOCK_POINT: [
        { key: 'groupExtra', label: 'UN', width: 1.4 },
        { key: 'group', label: 'Ponto de stock', width: 2 },
      ],
      BUSINESS_UNIT: [{ key: 'group', label: 'Unidade de Negócio', width: 2.4 }],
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
        { key: 'typeLabel', label: 'Tipo de movimento', width: 2 },
        { key: 'movements', label: 'Movimentos', type: 'integer', total: 'sum' },
        { key: 'quantityIn', label: 'Qtd. entrada', type: 'number', total: 'sum' },
        { key: 'quantityOut', label: 'Qtd. saída', type: 'number', total: 'sum' },
        { key: 'valueIn', label: 'Valor entradas', type: 'money', total: 'sum' },
        { key: 'valueOut', label: 'Valor saídas', type: 'money', total: 'sum' },
        { key: 'netValue', label: 'Valor líquido', type: 'money', total: 'sum' },
      ],
      rows,
      kpis: [
        { label: 'Movimentos', value: sum('movements'), type: 'integer' },
        { label: 'Valor das entradas', value: round(sum('valueIn')), type: 'money' },
        { label: 'Valor das saídas', value: round(sum('valueOut')), type: 'money' },
        { label: 'Valor líquido', value: round(sum('valueIn') - sum('valueOut')), type: 'money' },
      ],
      chart: {
        type: groupBy === 'MONTH' ? 'line' : 'bar',
        x: 'group',
        series: [
          { key: 'valueIn', label: 'Entradas' },
          { key: 'valueOut', label: 'Saídas' },
        ],
        limit: 20,
      },
      matrix: { rowKey: 'group', rowIdKey: 'groupId', rowLabel: groupColumns[groupBy]?.at(-1)?.label ?? 'Grupo', columnKey: 'typeLabel', columnIdKey: 'type', valueKey: 'netValue', valueType: 'money' },
      notes: ['Valores ao custo unitário registado em cada movimento. Matriz: valor líquido (entradas − saídas) por tipo de movimento.'],
    };
  },
};
