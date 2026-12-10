import { Prisma } from '@prisma/client';
import type { ReportDefinition, ReportResult } from '../../domain/report-definition';
import { LEAD_TIME_STAGES, LEAD_TIME_STAGE_LABEL, LeadTimeAccumulator } from './lead-time';
import {
  hasProductFilter,
  monthLabel,
  param,
  periodBounds,
  sqlInPeriod,
  sqlLocalMonth,
  sqlProductFilter,
  sqlTransferVisible,
} from './report-helpers';

interface Raw {
  id: string;
  createdAt: Date;
  submittedAt: Date | null;
  approvedAt: Date | null;
  destinationApprovedAt: Date | null;
  shippedAt: Date | null;
  receivedAt: Date | null;
  origin_id: string;
  origin: string;
  origin_bu_id: string;
  origin_bu: string;
  destination_id: string;
  destination: string;
  destination_bu_id: string;
  destination_bu: string;
  month: string;
}

export const tempoDeTramitacao: ReportDefinition = {
  key: 'tempo-de-tramitacao',
  theme: 'TRANSFERS',
  title: 'Tempo de Tramitação',
  description:
    'Tempo médio entre as etapas das remessas criadas no período (origem ou destino visível ao utilizador): ' +
    'Criação → Submissão, Submissão → Aprovação (concluída na aceitação do destino, nas remessas entre UN), ' +
    'Aprovação → Expedição, Expedição → Receção e Total (Criação → Receção). Cada etapa é a média simples das ' +
    'remessas em que essa etapa já ocorreu (ex.: remessas ainda em trânsito não entram em "Expedição → Receção"; ' +
    'retornos e envios complementares, criados já aprovados/expedidos, só entram nas etapas que têm). Datas dos ' +
    'registos de estado da remessa. Unidade: horas ou dias. Agrupamento por ponto/UN de origem ou de destino, ou por ' +
    'mês de criação. A linha de totais é a média ponderada de todas as remessas.',
  filters: {
    period: 'optional',
    defaultPeriodDays: 90,
    categories: true,
    products: true,
    groupBy: { options: ['STOCK_POINT', 'BUSINESS_UNIT', 'MONTH'], default: 'STOCK_POINT' },
    params: [
      {
        key: 'pointRole',
        label: 'Ponto / UN considerado',
        type: 'select',
        default: 'ORIGIN',
        options: [
          { value: 'ORIGIN', label: 'Origem' },
          { value: 'DESTINATION', label: 'Destino' },
        ],
      },
      {
        key: 'unit',
        label: 'Unidade',
        type: 'select',
        default: 'HOURS',
        options: [
          { value: 'HOURS', label: 'Horas' },
          { value: 'DAYS', label: 'Dias' },
        ],
      },
    ],
  },
  async run(ctx): Promise<ReportResult> {
    const { filters, scope } = ctx;
    const groupBy = filters.groupBy ?? 'STOCK_POINT';
    const unit = param(filters, 'unit', 'HOURS') === 'DAYS' ? 'DAYS' : 'HOURS';
    const byDestination = param(filters, 'pointRole', 'ORIGIN') === 'DESTINATION';
    const bounds = periodBounds(filters, scope.timeZone);
    const productCond = hasProductFilter(filters)
      ? Prisma.sql`AND EXISTS (SELECT 1 FROM transfer_lines tl WHERE tl."transferId" = t.id AND ${sqlProductFilter(Prisma.sql`tl."productId"`, filters)})`
      : Prisma.empty;

    const raw = await ctx.prisma.$queryRaw<Raw[]>`
      SELECT t.id, t."createdAt", t."submittedAt", t."approvedAt", t."destinationApprovedAt", t."shippedAt", t."receivedAt",
             o.id AS origin_id, o.name AS origin, ob.id AS origin_bu_id, ob.name AS origin_bu,
             d.id AS destination_id, d.name AS destination, db.id AS destination_bu_id, db.name AS destination_bu,
             ${sqlLocalMonth(Prisma.sql`t."createdAt"`, scope.timeZone)} AS month
      FROM transfers t
      JOIN stock_points o ON o.id = t."originStockPointId"
      JOIN business_units ob ON ob.id = o."businessUnitId"
      JOIN stock_points d ON d.id = t."destinationStockPointId"
      JOIN business_units db ON db.id = d."businessUnitId"
      WHERE ${sqlTransferVisible('t', ctx)}
        AND t.status <> 'DRAFT'
        AND ${sqlInPeriod(Prisma.sql`t."createdAt"`, bounds)}
        ${productCond}`;

    const groups = new Map<string, { key: string; label: string; bu?: string; acc: LeadTimeAccumulator }>();
    const overall = new LeadTimeAccumulator();
    for (const r of raw) {
      let key: string;
      let label: string;
      let bu: string | undefined;
      if (groupBy === 'MONTH') {
        key = r.month;
        label = monthLabel(r.month);
      } else if (groupBy === 'BUSINESS_UNIT') {
        key = byDestination ? r.destination_bu_id : r.origin_bu_id;
        label = byDestination ? r.destination_bu : r.origin_bu;
      } else {
        key = byDestination ? r.destination_id : r.origin_id;
        label = byDestination ? r.destination : r.origin;
        bu = byDestination ? r.destination_bu : r.origin_bu;
      }
      let g = groups.get(key);
      if (!g) {
        g = { key, label, bu, acc: new LeadTimeAccumulator() };
        groups.set(key, g);
      }
      g.acc.add(r);
      overall.add(r);
    }

    const sorted = [...groups.values()].sort((a, b) =>
      groupBy === 'MONTH' ? a.key.localeCompare(b.key) : a.label.localeCompare(b.label, 'pt'),
    );
    const rows = sorted.slice(0, ctx.limit).map((g) => ({
      key: g.key,
      label: g.label,
      ...(g.bu !== undefined ? { businessUnit: g.bu } : {}),
      transfers: g.acc.transfers,
      received: g.acc.counts.total,
      ...g.acc.averages(unit),
    }));
    const avg = overall.averages(unit);
    const suffix = unit === 'DAYS' ? ' (dias)' : ' (h)';
    const groupLabel =
      groupBy === 'MONTH' ? 'Mês de criação' : groupBy === 'BUSINESS_UNIT' ? (byDestination ? 'UN de destino' : 'UN de origem') : byDestination ? 'Ponto de destino' : 'Ponto de origem';

    return {
      columns: [
        { key: 'label', label: groupLabel, width: 3 },
        ...(groupBy === 'STOCK_POINT' ? [{ key: 'businessUnit', label: 'UN', width: 2 }] : []),
        { key: 'transfers', label: 'Remessas', type: 'integer', total: 'sum' },
        { key: 'received', label: 'Recebidas', type: 'integer', total: 'sum' },
        ...LEAD_TIME_STAGES.map((s) => ({
          key: s,
          label: LEAD_TIME_STAGE_LABEL[s] + suffix,
          type: 'number' as const,
          decimals: unit === 'DAYS' ? 2 : 1,
        })),
      ],
      rows,
      totals: { label: 'Média geral', transfers: overall.transfers, received: overall.counts.total, ...avg },
      chart: {
        type: 'stacked-bar',
        x: 'label',
        series: LEAD_TIME_STAGES.filter((s) => s !== 'total').map((s) => ({ key: s, label: LEAD_TIME_STAGE_LABEL[s] })),
        limit: 20,
      },
      kpis: [
        { label: `Tempo total médio${suffix}`, value: avg.total ?? '—', type: 'number' },
        { label: `Aprovação média${suffix}`, value: avg.submissionToApproval ?? '—', type: 'number' },
        { label: `Trânsito médio${suffix}`, value: avg.shippingToReceipt ?? '—', type: 'number' },
        { label: 'Remessas analisadas', value: overall.transfers, type: 'integer' },
        { label: 'Remessas recebidas', value: overall.counts.total, type: 'integer' },
      ],
      notes: ['Cada etapa é a média das remessas em que essa etapa já ocorreu; os valores das etapas não somam necessariamente o total.'],
    };
  },
};
