import { Prisma } from '@prisma/client';
import { reconcileLine } from '@/modules/inventories/domain/inventory-policy';
import type { ReportDefinition, ReportResult } from '../../domain/report-definition';
import {
  INVENTORY_STATUS_LABEL,
  INVENTORY_TYPE_LABEL,
  num,
  param,
  periodBounds,
  round,
  sqlInPeriod,
  sqlProductFilter,
  sqlUuidArray,
} from '../transfers/report-helpers';
import { inventoryStatuses } from './inventory-metrics';

/** Data de referência do inventário: regularização ou, se ainda por regularizar, o fecho da contagem. */
export const INVENTORY_DATE = Prisma.sql`COALESCE(i."regularizedAt", i."approvalRequestedAt", i."countClosedAt", i."createdAt")`;

interface Raw {
  inventory_id: string;
  inventory_number: string | null;
  inventory_type: string;
  inventory_status: string;
  inventory_date: Date;
  stock_point: string;
  business_unit: string;
  tolerance_pct: number;
  sku: string;
  product: string;
  category: string;
  lot_number: string | null;
  system_qty: unknown;
  counted_qty: unknown;
  unit_cost: unknown;
  reason: string | null;
}

export const diferencasDeInventario: ReportDefinition = {
  key: 'diferencas-de-inventario',
  theme: 'INVENTORY',
  title: 'Diferenças de Inventário',
  description:
    'Diferenças apuradas nos inventários dos pontos visíveis ao utilizador, por inventário e produto. Por omissão só ' +
    'inventários Regularizados (diferenças já aplicadas ao stock), com data de regularização no período; opcionalmente ' +
    'também os apurados por regularizar (Em Revisão / Aguarda Aprovação, pela data de fecho da contagem). Diferença = ' +
    'qtd. contada − qtd. do sistema (snapshot no início da contagem); valor = diferença × custo unitário do snapshot; ' +
    '% = diferença ÷ qtd. do sistema. "Fora da tolerância" segue a tolerância de inventário da UN. Sobras = diferenças ' +
    'positivas; faltas = negativas; valor absoluto = Σ |valor| (o valor do apuramento do inventário).',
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
        default: 'LINES',
        options: [
          { value: 'LINES', label: 'Por inventário e produto' },
          { value: 'INVENTORY', label: 'Por inventário (resumo)' },
        ],
      },
      { key: 'onlyDifferences', label: 'Só linhas com diferença', type: 'boolean', default: true },
      {
        key: 'includePending',
        label: 'Incluir inventários por regularizar',
        type: 'boolean',
        default: false,
        help: 'Inclui inventários Em Revisão e Aguarda Aprovação (diferenças ainda não aplicadas ao stock).',
      },
    ],
  },
  async run(ctx): Promise<ReportResult> {
    const { filters, scope } = ctx;
    const view = param(filters, 'view', 'LINES');
    const onlyDifferences = param(filters, 'onlyDifferences', true);
    const includePending = param(filters, 'includePending', false);
    const statuses = inventoryStatuses(includePending);
    const bounds = periodBounds(filters, scope.timeZone);

    const raw = await ctx.prisma.$queryRaw<Raw[]>`
      SELECT i.id AS inventory_id, i.number AS inventory_number, i.type::text AS inventory_type,
             i.status::text AS inventory_status, ${INVENTORY_DATE} AS inventory_date,
             sp.name AS stock_point, bu.name AS business_unit, bu."inventoryTolerancePct" AS tolerance_pct,
             p.sku, p.name AS product, c.name AS category, l."lotNumber" AS lot_number,
             l."systemQty"::float8 AS system_qty, l."countedQty"::float8 AS counted_qty,
             COALESCE(l."unitCost", 0)::float8 AS unit_cost, l.reason
      FROM inventories i
      JOIN inventory_lines l ON l."inventoryId" = i.id
      JOIN products p ON p.id = l."productId"
      JOIN categories c ON c.id = p."categoryId"
      JOIN stock_points sp ON sp.id = i."stockPointId"
      JOIN business_units bu ON bu.id = sp."businessUnitId"
      WHERE i."organizationId" = ${scope.organizationId}::uuid
        AND i."stockPointId" = ANY(${sqlUuidArray(scope.stockPointIds)})
        AND i.status::text = ANY(${statuses}::text[])
        AND ${sqlInPeriod(INVENTORY_DATE, bounds)}
        AND l."systemQty" IS NOT NULL AND l."countedQty" IS NOT NULL
        AND ${sqlProductFilter(Prisma.sql`l."productId"`, filters)}
      ORDER BY ${INVENTORY_DATE} DESC, i.number, p.name, l."lotNumber" NULLS FIRST`;

    const lines = raw.map((r) => {
      const systemQty = num(r.system_qty);
      const countedQty = num(r.counted_qty);
      const unitCost = num(r.unit_cost);
      const rec = reconcileLine({ systemQty, countedQty, unitCost }, num(r.tolerance_pct));
      return { r, systemQty, countedQty, unitCost, ...rec };
    });
    const withDiff = lines.filter((l) => l.diffQty !== 0);
    const positive = round(withDiff.filter((l) => l.diffValue > 0).reduce((s, l) => s + l.diffValue, 0), 2);
    const negative = round(withDiff.filter((l) => l.diffValue < 0).reduce((s, l) => s - l.diffValue, 0), 2);
    const kpis: ReportResult['kpis'] = [
      { label: 'Inventários', value: new Set(lines.map((l) => l.r.inventory_id)).size, type: 'integer' },
      { label: 'Linhas com diferença', value: withDiff.length, type: 'integer' },
      { label: 'Valor das sobras', value: positive, type: 'money' },
      { label: 'Valor das faltas', value: negative, type: 'money' },
      { label: 'Valor líquido', value: round(positive - negative, 2), type: 'money' },
      { label: 'Valor absoluto', value: round(positive + negative, 2), type: 'money' },
    ];

    if (view === 'INVENTORY') {
      const groups = new Map<string, typeof lines>();
      for (const l of lines) groups.set(l.r.inventory_id, [...(groups.get(l.r.inventory_id) ?? []), l]);
      const rows = [...groups.values()].slice(0, ctx.limit).map((g) => {
        const r = g[0].r;
        const diffs = g.filter((l) => l.diffQty !== 0);
        const pos = diffs.filter((l) => l.diffValue > 0).reduce((s, l) => s + l.diffValue, 0);
        const neg = diffs.filter((l) => l.diffValue < 0).reduce((s, l) => s - l.diffValue, 0);
        return {
          inventoryId: r.inventory_id,
          inventoryNumber: r.inventory_number,
          date: r.inventory_date,
          stockPoint: r.stock_point,
          type: INVENTORY_TYPE_LABEL[r.inventory_type] ?? r.inventory_type,
          status: INVENTORY_STATUS_LABEL[r.inventory_status] ?? r.inventory_status,
          lines: g.length,
          withDifference: diffs.length,
          flagged: g.filter((l) => l.flagged).length,
          positiveValue: round(pos, 2),
          negativeValue: round(neg, 2),
          netValue: round(pos - neg, 2),
          absValue: round(pos + neg, 2),
        };
      });
      return {
        columns: [
          { key: 'inventoryNumber', label: 'Inventário', link: '/inventario/{inventoryId}', width: 2 },
          { key: 'date', label: 'Data', type: 'datetime', width: 2 },
          { key: 'stockPoint', label: 'Ponto de stock', width: 3 },
          { key: 'type', label: 'Tipo' },
          { key: 'status', label: 'Estado' },
          { key: 'lines', label: 'Linhas contadas', type: 'integer', total: 'sum' },
          { key: 'withDifference', label: 'Com diferença', type: 'integer', total: 'sum' },
          { key: 'flagged', label: 'Fora da tolerância', type: 'integer', total: 'sum' },
          { key: 'positiveValue', label: 'Sobras (valor)', type: 'money', total: 'sum' },
          { key: 'negativeValue', label: 'Faltas (valor)', type: 'money', total: 'sum' },
          { key: 'netValue', label: 'Valor líquido', type: 'money', total: 'sum' },
          { key: 'absValue', label: 'Valor absoluto', type: 'money', total: 'sum' },
        ],
        rows,
        chart: {
          type: 'bar',
          x: 'inventoryNumber',
          series: [
            { key: 'positiveValue', label: 'Sobras' },
            { key: 'negativeValue', label: 'Faltas' },
          ],
          limit: 20,
        },
        kpis,
      };
    }

    const rows = (onlyDifferences ? withDiff : lines).slice(0, ctx.limit).map((l) => ({
      inventoryId: l.r.inventory_id,
      inventoryNumber: l.r.inventory_number,
      date: l.r.inventory_date,
      stockPoint: l.r.stock_point,
      status: INVENTORY_STATUS_LABEL[l.r.inventory_status] ?? l.r.inventory_status,
      sku: l.r.sku,
      product: l.r.product,
      category: l.r.category,
      lotNumber: l.r.lot_number,
      systemQty: round(l.systemQty, 3),
      countedQty: round(l.countedQty, 3),
      diffQty: l.diffQty,
      unitCost: round(l.unitCost, 2),
      diffValue: l.diffValue,
      diffPct: l.diffPct,
      flagged: l.flagged ? 'Sim' : 'Não',
      reason: l.r.reason,
    }));
    return {
      columns: [
        { key: 'inventoryNumber', label: 'Inventário', link: '/inventario/{inventoryId}', width: 2 },
        { key: 'date', label: 'Data', type: 'datetime', width: 2 },
        { key: 'stockPoint', label: 'Ponto de stock', width: 2 },
        { key: 'sku', label: 'SKU' },
        { key: 'product', label: 'Produto', width: 3 },
        { key: 'category', label: 'Categoria', width: 2 },
        { key: 'lotNumber', label: 'Lote' },
        { key: 'systemQty', label: 'Qtd. sistema', type: 'number', total: 'sum' },
        { key: 'countedQty', label: 'Qtd. contada', type: 'number', total: 'sum' },
        { key: 'diffQty', label: 'Diferença', type: 'number', total: 'sum' },
        { key: 'unitCost', label: 'Custo unit.', type: 'money' },
        { key: 'diffValue', label: 'Diferença (valor)', type: 'money', total: 'sum' },
        { key: 'diffPct', label: 'Diferença (%)', type: 'percent', decimals: 1 },
        { key: 'flagged', label: 'Fora da tolerância' },
        { key: 'reason', label: 'Motivo', width: 2 },
      ],
      rows,
      kpis,
    };
  },
};
