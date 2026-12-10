import { Prisma } from '@prisma/client';
import type { ReportDefinition, ReportResult } from '../../domain/report-definition';
import {
  TRANSFER_TYPE_LABEL,
  hasProductFilter,
  localDate,
  num,
  round,
  sqlProductFilter,
  sqlTransferVisible,
} from './report-helpers';

/**
 * Remessa em atraso (mesma regra da lista de Remessas — UC-T01): a data prevista de chegada já passou (dia local)
 * ou está expedida há mais de "Dias de alerta de trânsito" da UN de origem.
 */
export function isTransitOverdue(input: {
  shippedAt: Date;
  /** Data prevista (AAAA-MM-DD) ou null */
  expectedArrival: string | null;
  alertDays: number;
  now: Date;
  /** Hoje (AAAA-MM-DD) no fuso da organização */
  today: string;
}): boolean {
  if (input.expectedArrival && input.expectedArrival < input.today) return true;
  return input.now.getTime() - input.shippedAt.getTime() > input.alertDays * 24 * 3_600_000;
}

/** Dias (com 1 casa) desde a expedição. */
export function daysInTransit(shippedAt: Date, now: Date): number {
  return round(Math.max(0, now.getTime() - shippedAt.getTime()) / 86_400_000, 1);
}

interface Raw {
  id: string;
  number: string | null;
  type: string;
  shipped_at: Date;
  expected_arrival: string | null;
  origin: string;
  origin_bu: string;
  destination: string;
  destination_bu: string;
  alert_days: number;
  carrier: string | null;
  lines: number;
  quantity: unknown;
  value: unknown;
}

export const remessasEmTransito: ReportDefinition = {
  key: 'remessas-em-transito',
  theme: 'TRANSFERS',
  title: 'Remessas em Trânsito',
  description:
    'Remessas expedidas e ainda não recebidas (estado Em Trânsito) à data de geração, cuja origem ou destino é um ponto ' +
    'visível ao utilizador. Dias em trânsito = tempo desde a expedição. "Em atraso" (como na lista de Remessas) quando a ' +
    'data prevista de chegada já passou ou os dias em trânsito excedem o limite de alerta de trânsito da UN de origem ' +
    '(Configurações da UN). Quantidade = Σ quantidade expedida; valor = Σ quantidade expedida × custo fixado na ' +
    'expedição. Com filtro de categoria/produto, só as remessas com esses produtos e só essas linhas.',
  filters: {
    categories: true,
    products: true,
    params: [{ key: 'onlyOverdue', label: 'Só remessas em atraso', type: 'boolean', default: false }],
  },
  async run(ctx): Promise<ReportResult> {
    const { filters, scope } = ctx;
    const now = new Date();
    const today = scope.today ?? localDate(now, scope.timeZone);
    const productFilter = sqlProductFilter(Prisma.sql`tl."productId"`, filters);

    const raw = await ctx.prisma.$queryRaw<Raw[]>`
      SELECT t.id, t.number, t.type::text AS type, t."shippedAt" AS shipped_at,
             to_char(t."expectedArrivalDate", 'YYYY-MM-DD') AS expected_arrival,
             o.name AS origin, ob.name AS origin_bu, d.name AS destination, db.name AS destination_bu,
             ob."transitAlertDays" AS alert_days, t."carrierName" AS carrier,
             COUNT(tl.id)::int AS lines,
             COALESCE(SUM(tl."shippedQty"), 0)::float8 AS quantity,
             COALESCE(SUM(tl."shippedQty" * COALESCE(tl."unitCost", p."costPrice")), 0)::float8 AS value
      FROM transfers t
      JOIN stock_points o ON o.id = t."originStockPointId"
      JOIN business_units ob ON ob.id = o."businessUnitId"
      JOIN stock_points d ON d.id = t."destinationStockPointId"
      JOIN business_units db ON db.id = d."businessUnitId"
      LEFT JOIN transfer_lines tl ON tl."transferId" = t.id AND ${productFilter}
      LEFT JOIN products p ON p.id = tl."productId"
      WHERE ${sqlTransferVisible('t', ctx)} AND t.status = 'SHIPPED' AND t."shippedAt" IS NOT NULL
      GROUP BY t.id, o.name, ob.name, d.name, db.name, ob."transitAlertDays"
      ${hasProductFilter(filters) ? Prisma.sql`HAVING COUNT(tl.id) > 0` : Prisma.empty}
      ORDER BY t."shippedAt" ASC`;

    const all = raw.map((r) => {
      const overdue = isTransitOverdue({ shippedAt: r.shipped_at, expectedArrival: r.expected_arrival, alertDays: num(r.alert_days), now, today });
      return {
        transferId: r.id,
        transferNumber: r.number,
        type: TRANSFER_TYPE_LABEL[r.type] ?? r.type,
        origin: r.origin,
        originBusinessUnit: r.origin_bu,
        destination: r.destination,
        destinationBusinessUnit: r.destination_bu,
        shippedAt: r.shipped_at,
        expectedArrival: r.expected_arrival,
        daysInTransit: daysInTransit(r.shipped_at, now),
        alertDays: num(r.alert_days),
        overdue,
        overdueLabel: overdue ? 'Sim' : 'Não',
        carrier: r.carrier,
        lines: num(r.lines),
        quantity: round(num(r.quantity), 3),
        value: round(num(r.value), 2),
      };
    });
    const onlyOverdue = filters.params?.onlyOverdue === true;
    const rows = (onlyOverdue ? all.filter((r) => r.overdue) : all).slice(0, ctx.limit);
    const overdue = all.filter((r) => r.overdue);

    return {
      columns: [
        { key: 'transferNumber', label: 'Remessa', link: '/remessas/{transferId}', width: 2 },
        { key: 'type', label: 'Tipo' },
        { key: 'origin', label: 'Origem', width: 2 },
        { key: 'destination', label: 'Destino', width: 2 },
        { key: 'shippedAt', label: 'Expedida em', type: 'datetime', width: 2 },
        { key: 'expectedArrival', label: 'Chegada prevista', type: 'date' },
        { key: 'daysInTransit', label: 'Dias em trânsito', type: 'number', decimals: 1 },
        { key: 'alertDays', label: 'Limite (dias)', type: 'integer' },
        { key: 'overdueLabel', label: 'Em atraso' },
        { key: 'carrier', label: 'Transportador', width: 2 },
        { key: 'lines', label: 'Linhas', type: 'integer', total: 'sum' },
        { key: 'quantity', label: 'Quantidade', type: 'number', total: 'sum' },
        { key: 'value', label: 'Valor', type: 'money', total: 'sum' },
      ],
      rows,
      chart: { type: 'bar', x: 'transferNumber', series: [{ key: 'daysInTransit', label: 'Dias em trânsito' }], limit: 20 },
      kpis: [
        { label: 'Em trânsito', value: all.length, type: 'integer' },
        { label: 'Em atraso', value: overdue.length, type: 'integer' },
        { label: 'Valor em trânsito', value: round(all.reduce((s, r) => s + r.value, 0), 2), type: 'money' },
        { label: 'Valor em atraso', value: round(overdue.reduce((s, r) => s + r.value, 0), 2), type: 'money' },
        { label: 'Máx. dias em trânsito', value: all.length ? Math.max(...all.map((r) => r.daysInTransit)) : 0, type: 'number' },
      ],
      notes: overdue.length ? [`${overdue.length} remessa(s) em atraso (coluna "Em atraso" = Sim).`] : undefined,
    };
  },
};
