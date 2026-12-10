import { Prisma } from '@prisma/client';
import type { ReportDefinition, ReportResult } from '../../domain/report-definition';
import { num, param, periodBounds, round, sqlInPeriod, sqlProductFilter, sqlTransferVisible } from './report-helpers';

type Measure = 'VALUE' | 'QUANTITY' | 'COUNT';

const MEASURE_LABEL: Record<Measure, string> = { VALUE: 'Valor expedido', QUANTITY: 'Quantidade expedida', COUNT: 'Remessas' };
const MEASURE_KEY: Record<Measure, string> = { VALUE: 'value', QUANTITY: 'quantity', COUNT: 'count' };
const MEASURE_TYPE = { VALUE: 'money', QUANTITY: 'number', COUNT: 'integer' } as const;

interface Raw {
  origin_id: string;
  origin: string;
  origin_bu: string;
  destination_id: string;
  destination: string;
  destination_bu: string;
  count: number;
  lines: number;
  quantity: unknown;
  value: unknown;
  received_qty: unknown;
}

export const remessasEntrePontos: ReportDefinition = {
  key: 'remessas-entre-pontos',
  theme: 'TRANSFERS',
  title: 'Remessas entre Pontos (Matriz Origem × Destino)',
  description:
    'Quantidade e valor enviados entre cada par de pontos de stock (origem → destino) pelas remessas expedidas no período ' +
    '(data de expedição), qualquer que seja o estado atual (em trânsito, recebida, com divergências, fechada — inclui ' +
    'retornos). Quantidade = Σ quantidade expedida; valor = Σ quantidade expedida × custo unitário fixado na expedição; ' +
    'quantidade recebida = Σ quantidade conforme recebida (só remessas já recebidas). Visíveis as remessas cuja origem ou ' +
    'destino é um ponto do utilizador. A matriz mostra a medida escolhida em "Medida da matriz".',
  filters: {
    period: 'optional',
    defaultPeriodDays: 30,
    categories: true,
    products: true,
    params: [
      {
        key: 'measure',
        label: 'Medida da matriz',
        type: 'select',
        default: 'VALUE',
        options: [
          { value: 'VALUE', label: 'Valor expedido' },
          { value: 'QUANTITY', label: 'Quantidade expedida' },
          { value: 'COUNT', label: 'Número de remessas' },
        ],
      },
    ],
  },
  async run(ctx): Promise<ReportResult> {
    const { filters, scope } = ctx;
    const measureParam = param(filters, 'measure', 'VALUE');
    const measure: Measure = measureParam === 'QUANTITY' || measureParam === 'COUNT' ? measureParam : 'VALUE';
    const bounds = periodBounds(filters, scope.timeZone);

    const raw = await ctx.prisma.$queryRaw<Raw[]>`
      SELECT o.id AS origin_id, o.name AS origin, ob.name AS origin_bu,
             d.id AS destination_id, d.name AS destination, db.name AS destination_bu,
             COUNT(DISTINCT t.id)::int AS count, COUNT(tl.id)::int AS lines,
             COALESCE(SUM(tl."shippedQty"), 0)::float8 AS quantity,
             COALESCE(SUM(tl."shippedQty" * COALESCE(tl."unitCost", p."costPrice")), 0)::float8 AS value,
             COALESCE(SUM(tl."receivedQty"), 0)::float8 AS received_qty
      FROM transfers t
      JOIN transfer_lines tl ON tl."transferId" = t.id
      JOIN products p ON p.id = tl."productId"
      JOIN stock_points o ON o.id = t."originStockPointId"
      JOIN business_units ob ON ob.id = o."businessUnitId"
      JOIN stock_points d ON d.id = t."destinationStockPointId"
      JOIN business_units db ON db.id = d."businessUnitId"
      WHERE ${sqlTransferVisible('t', ctx)}
        AND t."shippedAt" IS NOT NULL
        AND t.status IN ('SHIPPED', 'RECEIVED', 'RECEIVED_WITH_DISCREPANCIES', 'CLOSED')
        AND ${sqlInPeriod(Prisma.sql`t."shippedAt"`, bounds)}
        AND COALESCE(tl."shippedQty", 0) > 0
        AND ${sqlProductFilter(Prisma.sql`tl."productId"`, filters)}
      GROUP BY o.id, o.name, ob.name, d.id, d.name, db.name
      ORDER BY value DESC, o.name, d.name
      LIMIT ${ctx.limit}`;

    const rows = raw.map((r) => ({
      originId: r.origin_id,
      origin: r.origin,
      originBusinessUnit: r.origin_bu,
      destinationId: r.destination_id,
      destination: r.destination,
      destinationBusinessUnit: r.destination_bu,
      route: `${r.origin} → ${r.destination}`,
      interUnit: r.origin_bu !== r.destination_bu ? 'Sim' : 'Não',
      count: num(r.count),
      lines: num(r.lines),
      quantity: round(num(r.quantity), 3),
      receivedQty: round(num(r.received_qty), 3),
      value: round(num(r.value), 2),
    }));

    const sum = (k: 'count' | 'quantity' | 'value') => rows.reduce((s, r) => s + r[k], 0);
    const pairs = rows.length;
    const interUnitValue = rows.filter((r) => r.interUnit === 'Sim').reduce((s, r) => s + r.value, 0);

    return {
      columns: [
        { key: 'origin', label: 'Origem', width: 3 },
        { key: 'originBusinessUnit', label: 'UN origem', width: 2 },
        { key: 'destination', label: 'Destino', width: 3 },
        { key: 'destinationBusinessUnit', label: 'UN destino', width: 2 },
        { key: 'interUnit', label: 'Entre UN' },
        { key: 'count', label: 'Remessas', type: 'integer', total: 'sum' },
        { key: 'lines', label: 'Linhas', type: 'integer', total: 'sum' },
        { key: 'quantity', label: 'Qtd. expedida', type: 'number', total: 'sum' },
        { key: 'receivedQty', label: 'Qtd. recebida', type: 'number', total: 'sum' },
        { key: 'value', label: 'Valor expedido', type: 'money', total: 'sum' },
      ],
      rows,
      matrix: {
        rowKey: 'origin',
        rowLabel: 'Origem \\ Destino',
        columnKey: 'destination',
        valueKey: MEASURE_KEY[measure],
        valueType: MEASURE_TYPE[measure],
      },
      chart: { type: 'bar', x: 'route', series: [{ key: MEASURE_KEY[measure], label: MEASURE_LABEL[measure] }], limit: 15 },
      kpis: [
        { label: 'Remessas expedidas', value: sum('count'), type: 'integer' },
        { label: 'Quantidade expedida', value: round(sum('quantity'), 3), type: 'number' },
        { label: 'Valor expedido', value: round(sum('value'), 2), type: 'money' },
        { label: 'Pares origem → destino', value: pairs, type: 'integer' },
        { label: 'Valor entre UN', value: round(interUnitValue, 2), type: 'money' },
      ],
    };
  },
};
