import { Prisma } from '@prisma/client';
import type { ReportColumn, ReportDefinition, ReportResult } from '../../domain/report-definition';
import {
  DISCREPANCY_STATUS_LABEL,
  DISCREPANCY_TYPE_LABEL,
  RESOLUTION_LABEL,
  RESPONSIBLE_LABEL,
  TRANSFER_STATUS_LABEL,
  num,
  param,
  periodBounds,
  round,
  sqlInPeriod,
  sqlProductFilter,
  sqlTransferVisible,
} from './report-helpers';

export interface DiscrepancyItem {
  type: string;
  status: string;
  quantity: number;
  value: number;
  transferId: string;
}

export interface DiscrepancySummary {
  discrepancies: number;
  transfers: number;
  shortageQty: number;
  shortageValue: number;
  surplusQty: number;
  surplusValue: number;
  damageQty: number;
  damageValue: number;
  pending: number;
  pendingValue: number;
  resolved: number;
}

/** Soma faltas/sobras/danos (quantidade e valor) e conta as divergências por tratar (abertas ou em disputa). */
export function summarizeDiscrepancies(items: DiscrepancyItem[]): DiscrepancySummary {
  const s: DiscrepancySummary = {
    discrepancies: items.length,
    transfers: new Set(items.map((i) => i.transferId)).size,
    shortageQty: 0,
    shortageValue: 0,
    surplusQty: 0,
    surplusValue: 0,
    damageQty: 0,
    damageValue: 0,
    pending: 0,
    pendingValue: 0,
    resolved: 0,
  };
  for (const i of items) {
    if (i.type === 'SHORTAGE') {
      s.shortageQty += i.quantity;
      s.shortageValue += i.value;
    } else if (i.type === 'SURPLUS') {
      s.surplusQty += i.quantity;
      s.surplusValue += i.value;
    } else if (i.type === 'DAMAGE') {
      s.damageQty += i.quantity;
      s.damageValue += i.value;
    }
    if (i.status === 'RESOLVED') s.resolved += 1;
    else {
      s.pending += 1;
      s.pendingValue += i.value;
    }
  }
  for (const k of ['shortageQty', 'surplusQty', 'damageQty'] as const) s[k] = round(s[k], 3);
  for (const k of ['shortageValue', 'surplusValue', 'damageValue', 'pendingValue'] as const) s[k] = round(s[k], 2);
  return s;
}

interface Raw {
  id: string;
  type: string;
  status: string;
  resolution: string | null;
  responsible: string | null;
  quantity: unknown;
  unit_cost: unknown;
  lot_number: string | null;
  created_at: Date;
  resolved_at: Date | null;
  transfer_id: string;
  transfer_number: string | null;
  transfer_status: string;
  received_at: Date | null;
  origin: string;
  destination_id: string;
  destination: string;
  destination_bu: string;
  sku: string;
  product: string;
}

const TYPE_COLUMNS: ReportColumn[] = [
  { key: 'shortageQty', label: 'Faltas (qtd.)', type: 'number', total: 'sum' },
  { key: 'shortageValue', label: 'Faltas (valor)', type: 'money', total: 'sum' },
  { key: 'surplusQty', label: 'Sobras (qtd.)', type: 'number', total: 'sum' },
  { key: 'surplusValue', label: 'Sobras (valor)', type: 'money', total: 'sum' },
  { key: 'damageQty', label: 'Danos (qtd.)', type: 'number', total: 'sum' },
  { key: 'damageValue', label: 'Danos (valor)', type: 'money', total: 'sum' },
  { key: 'pending', label: 'Por tratar', type: 'integer', total: 'sum' },
  { key: 'resolved', label: 'Resolvidas', type: 'integer', total: 'sum' },
];

const VALUE_SERIES = [
  { key: 'shortageValue', label: 'Faltas' },
  { key: 'surplusValue', label: 'Sobras' },
  { key: 'damageValue', label: 'Danos' },
];

export const divergenciasDeRemessa: ReportDefinition = {
  key: 'divergencias-de-remessa',
  theme: 'TRANSFERS',
  title: 'Divergências de Remessa',
  description:
    'Faltas, sobras e danos registados na receção das remessas (UC-T05/UC-T06), com data de registo no período, das ' +
    'remessas cuja origem ou destino é um ponto visível ao utilizador. Valor = quantidade da divergência × custo unitário ' +
    'da linha fixado na expedição (ou preço de custo do produto). "Por tratar" = divergências abertas ou em disputa ' +
    '(a quantidade em falta não pertence a nenhum ponto enquanto estiver por tratar). Apresentação por remessa, por ' +
    'ponto de destino (onde a receção foi conferida) ou detalhe por divergência, com a resolução e o responsável.',
  filters: {
    period: 'optional',
    defaultPeriodDays: 90,
    categories: true,
    products: true,
    params: [
      {
        key: 'view',
        label: 'Apresentação',
        type: 'select',
        default: 'TRANSFER',
        options: [
          { value: 'TRANSFER', label: 'Por remessa' },
          { value: 'POINT', label: 'Por ponto de destino' },
          { value: 'DETAIL', label: 'Detalhe (por divergência)' },
        ],
      },
      {
        key: 'status',
        label: 'Estado da divergência',
        type: 'select',
        default: 'ALL',
        options: [
          { value: 'ALL', label: 'Todas' },
          { value: 'PENDING', label: 'Por tratar (abertas ou em disputa)' },
          { value: 'RESOLVED', label: 'Resolvidas' },
        ],
      },
    ],
  },
  async run(ctx): Promise<ReportResult> {
    const { filters, scope } = ctx;
    const view = param(filters, 'view', 'TRANSFER');
    const statusParam = param(filters, 'status', 'ALL');
    const statusCond =
      statusParam === 'PENDING'
        ? Prisma.sql`d.status IN ('OPEN', 'DISPUTED')`
        : statusParam === 'RESOLVED'
          ? Prisma.sql`d.status = 'RESOLVED'`
          : Prisma.sql`TRUE`;
    const bounds = periodBounds(filters, scope.timeZone);

    const raw = await ctx.prisma.$queryRaw<Raw[]>`
      SELECT d.id, d.type::text AS type, d.status::text AS status, d.resolution::text AS resolution, d.responsible,
             d.quantity::float8 AS quantity, COALESCE(tl."unitCost", p."costPrice")::float8 AS unit_cost,
             d."lotNumber" AS lot_number, d."createdAt" AS created_at, d."resolvedAt" AS resolved_at,
             t.id AS transfer_id, t.number AS transfer_number, t.status::text AS transfer_status, t."receivedAt" AS received_at,
             o.name AS origin, de.id AS destination_id, de.name AS destination, db.name AS destination_bu,
             p.sku, p.name AS product
      FROM transfer_discrepancies d
      JOIN transfers t ON t.id = d."transferId"
      JOIN transfer_lines tl ON tl.id = d."lineId"
      JOIN products p ON p.id = d."productId"
      JOIN stock_points o ON o.id = t."originStockPointId"
      JOIN stock_points de ON de.id = t."destinationStockPointId"
      JOIN business_units db ON db.id = de."businessUnitId"
      WHERE d."organizationId" = ${scope.organizationId}::uuid
        AND ${sqlTransferVisible('t', ctx)}
        AND ${sqlInPeriod(Prisma.sql`d."createdAt"`, bounds)}
        AND ${sqlProductFilter(Prisma.sql`d."productId"`, filters)}
        AND ${statusCond}
      ORDER BY d."createdAt" DESC, t.number, p.name
      ${view === 'DETAIL' ? Prisma.sql`LIMIT ${ctx.limit}` : Prisma.empty}`;

    const items = raw.map((r) => {
      const quantity = num(r.quantity);
      const unitCost = num(r.unit_cost);
      return { r, type: r.type, status: r.status, quantity, unitCost, value: round(quantity * unitCost, 2), transferId: r.transfer_id };
    });
    const total = summarizeDiscrepancies(items);
    const kpis: ReportResult['kpis'] = [
      { label: 'Divergências', value: total.discrepancies, type: 'integer' },
      { label: 'Remessas afetadas', value: total.transfers, type: 'integer' },
      { label: 'Valor das faltas', value: total.shortageValue, type: 'money' },
      { label: 'Valor das sobras', value: total.surplusValue, type: 'money' },
      { label: 'Valor dos danos', value: total.damageValue, type: 'money' },
      { label: 'Por tratar', value: total.pending, type: 'integer' },
    ];

    if (view === 'DETAIL') {
      return {
        columns: [
          { key: 'transferNumber', label: 'Remessa', link: '/remessas/{transferId}', width: 2 },
          { key: 'createdAt', label: 'Registada em', type: 'datetime', width: 2 },
          { key: 'origin', label: 'Origem', width: 2 },
          { key: 'destination', label: 'Destino', width: 2 },
          { key: 'sku', label: 'SKU' },
          { key: 'product', label: 'Produto', width: 3 },
          { key: 'lotNumber', label: 'Lote' },
          { key: 'typeLabel', label: 'Tipo' },
          { key: 'quantity', label: 'Quantidade', type: 'number', total: 'sum' },
          { key: 'unitCost', label: 'Custo unit.', type: 'money' },
          { key: 'value', label: 'Valor', type: 'money', total: 'sum' },
          { key: 'statusLabel', label: 'Estado' },
          { key: 'resolutionLabel', label: 'Resolução', width: 2 },
          { key: 'responsibleLabel', label: 'Responsável' },
          { key: 'resolvedAt', label: 'Resolvida em', type: 'datetime', width: 2 },
        ],
        rows: items.map(({ r, quantity, unitCost, value }) => ({
          id: r.id,
          transferId: r.transfer_id,
          transferNumber: r.transfer_number,
          createdAt: r.created_at,
          origin: r.origin,
          destination: r.destination,
          sku: r.sku,
          product: r.product,
          lotNumber: r.lot_number,
          type: r.type,
          typeLabel: DISCREPANCY_TYPE_LABEL[r.type] ?? r.type,
          quantity: round(quantity, 3),
          unitCost: round(unitCost, 2),
          value,
          status: r.status,
          statusLabel: DISCREPANCY_STATUS_LABEL[r.status] ?? r.status,
          resolutionLabel: r.resolution ? (RESOLUTION_LABEL[r.resolution] ?? r.resolution) : null,
          responsibleLabel: r.responsible ? (RESPONSIBLE_LABEL[r.responsible] ?? r.responsible) : null,
          resolvedAt: r.resolved_at,
        })),
        kpis,
      };
    }

    if (view === 'POINT') {
      const groups = new Map<string, { destination: string; businessUnit: string; items: typeof items }>();
      for (const i of items) {
        const g = groups.get(i.r.destination_id) ?? { destination: i.r.destination, businessUnit: i.r.destination_bu, items: [] };
        g.items.push(i);
        groups.set(i.r.destination_id, g);
      }
      const rows = [...groups.entries()]
        .map(([id, g]) => ({ stockPointId: id, destination: g.destination, businessUnit: g.businessUnit, ...summarizeDiscrepancies(g.items) }))
        .sort((a, b) => a.destination.localeCompare(b.destination, 'pt'))
        .slice(0, ctx.limit);
      return {
        columns: [
          { key: 'destination', label: 'Ponto de destino', width: 3 },
          { key: 'businessUnit', label: 'UN', width: 2 },
          { key: 'transfers', label: 'Remessas', type: 'integer', total: 'sum' },
          { key: 'discrepancies', label: 'Divergências', type: 'integer', total: 'sum' },
          ...TYPE_COLUMNS,
          { key: 'pendingValue', label: 'Valor por tratar', type: 'money', total: 'sum' },
        ],
        rows,
        chart: { type: 'stacked-bar', x: 'destination', series: VALUE_SERIES, limit: 20 },
        kpis,
      };
    }

    const groups = new Map<string, typeof items>();
    for (const i of items) groups.set(i.transferId, [...(groups.get(i.transferId) ?? []), i]);
    const rows = [...groups.values()].slice(0, ctx.limit).map((g) => {
      const r = g[0].r;
      const s = summarizeDiscrepancies(g);
      return {
        transferId: r.transfer_id,
        transferNumber: r.transfer_number,
        receivedAt: r.received_at,
        origin: r.origin,
        destination: r.destination,
        transferStatus: TRANSFER_STATUS_LABEL[r.transfer_status] ?? r.transfer_status,
        discrepancies: s.discrepancies,
        shortageQty: s.shortageQty,
        shortageValue: s.shortageValue,
        surplusQty: s.surplusQty,
        surplusValue: s.surplusValue,
        damageQty: s.damageQty,
        damageValue: s.damageValue,
        pending: s.pending,
        resolved: s.resolved,
      };
    });
    return {
      columns: [
        { key: 'transferNumber', label: 'Remessa', link: '/remessas/{transferId}', width: 2 },
        { key: 'receivedAt', label: 'Recebida em', type: 'datetime', width: 2 },
        { key: 'origin', label: 'Origem', width: 2 },
        { key: 'destination', label: 'Destino', width: 2 },
        { key: 'transferStatus', label: 'Estado da remessa', width: 2 },
        { key: 'discrepancies', label: 'Divergências', type: 'integer', total: 'sum' },
        ...TYPE_COLUMNS,
      ],
      rows,
      chart: { type: 'stacked-bar', x: 'transferNumber', series: VALUE_SERIES, limit: 20 },
      kpis,
    };
  },
};
