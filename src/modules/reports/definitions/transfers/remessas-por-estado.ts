import { Prisma } from '@prisma/client';
import type { ReportColumn, ReportDefinition, ReportResult } from '../../domain/report-definition';
import {
  hasProductFilter,
  monthLabel,
  num,
  pct,
  periodBounds,
  round,
  sqlInPeriod,
  sqlLocalMonth,
  sqlProductFilter,
  sqlTransferVisible,
} from './report-helpers';
import { StatusAggregate, pivotByStatus, statusLabel } from './transfer-status-pivot';

/** Quantidade de referência da linha (como na lista de remessas): expedida → aprovada → pedida. */
export const TRANSFER_LINE_QTY = Prisma.sql`COALESCE(tl."shippedQty", tl."approvedQty", tl."requestedQty")`;
/** Custo da linha: custo fixado na expedição ou, antes disso, o preço de custo atual do produto. */
export const TRANSFER_LINE_COST = Prisma.sql`COALESCE(tl."unitCost", p."costPrice")`;

interface Raw {
  key: string;
  label: string;
  status: string;
  count: number;
  lines: number;
  quantity: unknown;
  value: unknown;
}

export const remessasPorEstado: ReportDefinition = {
  key: 'remessas-por-estado',
  theme: 'TRANSFERS',
  title: 'Remessas por Estado',
  description:
    'Número e valor das remessas criadas no período, por estado atual. Conta cada remessa em que a origem ou o destino ' +
    'é um ponto de stock visível ao utilizador (data de criação no período). Valor = Σ quantidade × custo unitário das ' +
    'linhas, com quantidade = expedida (ou aprovada, ou pedida, se ainda não expedida) e custo = custo fixado na expedição ' +
    '(ou o preço de custo atual do produto, antes da expedição) — o mesmo valor da lista de Remessas. Com filtro de ' +
    'categoria/produto contam-se as remessas com pelo menos uma linha desses produtos e só essas linhas entram na ' +
    'quantidade e no valor. Agrupamento "por ponto" usa o ponto de origem.',
  filters: {
    period: 'optional',
    defaultPeriodDays: 30,
    categories: true,
    products: true,
    groupBy: { options: ['STATUS', 'STOCK_POINT', 'MONTH'], default: 'STATUS' },
  },
  async run(ctx): Promise<ReportResult> {
    const { filters, scope } = ctx;
    const groupBy = filters.groupBy ?? 'STATUS';
    const bounds = periodBounds(filters, scope.timeZone);
    const productFilter = sqlProductFilter(Prisma.sql`tl."productId"`, filters);

    const keyExpr =
      groupBy === 'STOCK_POINT'
        ? { key: Prisma.sql`o.id::text`, label: Prisma.sql`o.name || ' (' || ob.name || ')'` }
        : groupBy === 'MONTH'
          ? { key: sqlLocalMonth(Prisma.sql`t."createdAt"`, scope.timeZone), label: sqlLocalMonth(Prisma.sql`t."createdAt"`, scope.timeZone) }
          : { key: Prisma.sql`''`, label: Prisma.sql`''` };

    const raw = await ctx.prisma.$queryRaw<Raw[]>`
      WITH per_transfer AS (
        SELECT t.id, t.status::text AS status, t."createdAt", t."originStockPointId",
               COUNT(tl.id)::int AS lines,
               COALESCE(SUM(${TRANSFER_LINE_QTY}), 0) AS quantity,
               COALESCE(SUM(${TRANSFER_LINE_QTY} * ${TRANSFER_LINE_COST}), 0) AS value
        FROM transfers t
        LEFT JOIN transfer_lines tl ON tl."transferId" = t.id AND ${productFilter}
        LEFT JOIN products p ON p.id = tl."productId"
        WHERE ${sqlTransferVisible('t', ctx)} AND ${sqlInPeriod(Prisma.sql`t."createdAt"`, bounds)}
        GROUP BY t.id
        ${hasProductFilter(filters) ? Prisma.sql`HAVING COUNT(tl.id) > 0` : Prisma.empty}
      )
      SELECT ${keyExpr.key} AS key, ${keyExpr.label} AS label, t.status,
             COUNT(*)::int AS count, SUM(t.lines)::int AS lines,
             SUM(t.quantity)::float8 AS quantity, SUM(t.value)::float8 AS value
      FROM per_transfer t
      JOIN stock_points o ON o.id = t."originStockPointId"
      JOIN business_units ob ON ob.id = o."businessUnitId"
      GROUP BY 1, 2, 3
      ORDER BY 2, 1`;

    const aggregates: StatusAggregate[] = raw.map((r) => ({
      key: r.key,
      label: groupBy === 'MONTH' ? monthLabel(r.label) : r.label,
      status: r.status,
      count: num(r.count),
      lines: num(r.lines),
      quantity: num(r.quantity),
      value: round(num(r.value), 2),
    }));

    const totalCount = aggregates.reduce((s, r) => s + r.count, 0);
    const totalValue = round(aggregates.reduce((s, r) => s + r.value, 0), 2);
    const countOf = (status: string) => aggregates.filter((r) => r.status === status).reduce((s, r) => s + r.count, 0);
    const kpis: ReportResult['kpis'] = [
      { label: 'Remessas', value: totalCount, type: 'integer' },
      { label: 'Valor total', value: totalValue, type: 'money' },
      { label: 'Em trânsito', value: countOf('SHIPPED'), type: 'integer' },
      { label: 'Com divergências', value: countOf('RECEIVED_WITH_DISCREPANCIES'), type: 'integer' },
      { label: 'Canceladas / rejeitadas', value: countOf('CANCELLED') + countOf('REJECTED'), type: 'integer' },
    ];

    if (groupBy === 'STATUS') {
      const { statuses } = pivotByStatus(aggregates);
      const rows = statuses.map((s) => {
        const r = aggregates.find((a) => a.status === s)!;
        return {
          status: s,
          statusLabel: statusLabel(s),
          count: r.count,
          lines: r.lines,
          quantity: round(r.quantity, 3),
          value: r.value,
          share: pct(r.count, totalCount),
        };
      });
      return {
        columns: [
          { key: 'statusLabel', label: 'Estado', width: 3 },
          { key: 'count', label: 'Remessas', type: 'integer', total: 'sum' },
          { key: 'lines', label: 'Linhas', type: 'integer', total: 'sum' },
          { key: 'quantity', label: 'Quantidade', type: 'number', total: 'sum' },
          { key: 'value', label: 'Valor', type: 'money', total: 'sum' },
          { key: 'share', label: '% das remessas', type: 'percent', decimals: 1 },
        ],
        rows: rows.slice(0, ctx.limit),
        totals: { statusLabel: 'Total', count: totalCount, lines: rows.reduce((s, r) => s + r.lines, 0), quantity: round(rows.reduce((s, r) => s + r.quantity, 0), 3), value: totalValue, share: totalCount ? 100 : null },
        chart: { type: 'pie', x: 'statusLabel', series: [{ key: 'count', label: 'Remessas' }] },
        kpis,
      };
    }

    const pivot = pivotByStatus(aggregates);
    const statusColumns: ReportColumn[] = pivot.statuses.map((s) => ({ key: `status_${s}`, label: statusLabel(s), type: 'integer', total: 'sum' }));
    const rows = pivot.rows.map((r) => ({ ...r, ...(groupBy === 'STOCK_POINT' ? { stockPointId: r.key } : { month: r.key }) }));
    return {
      columns: [
        { key: 'label', label: groupBy === 'MONTH' ? 'Mês' : 'Ponto de origem', width: 3 },
        ...statusColumns,
        { key: 'count', label: 'Total remessas', type: 'integer', total: 'sum' },
        { key: 'value', label: 'Valor', type: 'money', total: 'sum' },
      ],
      rows: rows.slice(0, ctx.limit),
      chart: {
        type: 'stacked-bar',
        x: 'label',
        series: pivot.statuses.map((s) => ({ key: `status_${s}`, label: statusLabel(s) })),
        limit: 20,
      },
      kpis,
    };
  },
};
