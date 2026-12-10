import { Prisma } from '@prisma/client';
import type { ReportColumn, ReportDefinition, ReportResult } from '../../domain/report-definition';
import {
  monthLabel,
  num,
  param,
  periodBounds,
  sqlInPeriod,
  sqlLocalMonth,
  sqlProductFilter,
  sqlUuidArray,
} from '../transfers/report-helpers';
import { INVENTORY_DATE } from './diferencas-de-inventario';
import { CountedLine, accuracyOf, inventoryStatuses } from './inventory-metrics';

interface Raw {
  inventory_id: string;
  month: string;
  stock_point_id: string;
  stock_point: string;
  business_unit_id: string;
  business_unit: string;
  tolerance_pct: number;
  system_qty: unknown;
  counted_qty: unknown;
  unit_cost: unknown;
}

export const exatidaoDeInventario: ReportDefinition = {
  key: 'exatidao-de-inventario',
  theme: 'INVENTORY',
  title: 'Exatidão de Inventário',
  description:
    'Percentagem de linhas contadas sem diferença, por ponto de stock e mês (data de regularização do inventário), ' +
    'nos pontos visíveis ao utilizador. Exatidão = linhas sem diferença ÷ linhas contadas × 100, em que "sem diferença" ' +
    'é qtd. contada = qtd. do sistema (ou, com "Considerar a tolerância da UN", diferença dentro da tolerância de ' +
    'inventário da UN). Exatidão em valor = 1 − Σ|diferença em valor| ÷ valor do sistema (qtd. sistema × custo). ' +
    'Por omissão só inventários Regularizados; opcionalmente também os apurados por regularizar. A linha de totais ' +
    'é ponderada pelo número de linhas.',
  filters: {
    period: 'optional',
    defaultPeriodDays: 365,
    categories: true,
    products: true,
    groupBy: { options: ['STOCK_POINT', 'MONTH', 'BUSINESS_UNIT'], default: 'STOCK_POINT' },
    params: [
      { key: 'useTolerance', label: 'Considerar a tolerância da UN', type: 'boolean', default: false },
      { key: 'includePending', label: 'Incluir inventários por regularizar', type: 'boolean', default: false },
    ],
  },
  async run(ctx): Promise<ReportResult> {
    const { filters, scope } = ctx;
    const groupBy = filters.groupBy ?? 'STOCK_POINT';
    const useTolerance = param(filters, 'useTolerance', false);
    const statuses = inventoryStatuses(param(filters, 'includePending', false));
    const bounds = periodBounds(filters, scope.timeZone);

    const raw = await ctx.prisma.$queryRaw<Raw[]>`
      SELECT i.id AS inventory_id, ${sqlLocalMonth(INVENTORY_DATE, scope.timeZone)} AS month,
             sp.id AS stock_point_id, sp.name AS stock_point, bu.id AS business_unit_id, bu.name AS business_unit,
             bu."inventoryTolerancePct" AS tolerance_pct,
             l."systemQty"::float8 AS system_qty, l."countedQty"::float8 AS counted_qty,
             COALESCE(l."unitCost", 0)::float8 AS unit_cost
      FROM inventories i
      JOIN inventory_lines l ON l."inventoryId" = i.id
      JOIN stock_points sp ON sp.id = i."stockPointId"
      JOIN business_units bu ON bu.id = sp."businessUnitId"
      WHERE i."organizationId" = ${scope.organizationId}::uuid
        AND i."stockPointId" = ANY(${sqlUuidArray(scope.stockPointIds)})
        AND i.status::text = ANY(${statuses}::text[])
        AND ${sqlInPeriod(INVENTORY_DATE, bounds)}
        AND l."systemQty" IS NOT NULL AND l."countedQty" IS NOT NULL
        AND ${sqlProductFilter(Prisma.sql`l."productId"`, filters)}`;

    type Group = { key: string; month: string | null; label: string; businessUnit?: string; inventories: Set<string>; lines: CountedLine[] };
    const groups = new Map<string, Group>();
    for (const r of raw) {
      let key: string;
      let g: Omit<Group, 'inventories' | 'lines'>;
      if (groupBy === 'MONTH') {
        key = r.month;
        g = { key, month: r.month, label: monthLabel(r.month) };
      } else if (groupBy === 'BUSINESS_UNIT') {
        key = `${r.business_unit_id}|${r.month}`;
        g = { key, month: r.month, label: r.business_unit };
      } else {
        key = `${r.stock_point_id}|${r.month}`;
        g = { key, month: r.month, label: r.stock_point, businessUnit: r.business_unit };
      }
      let group = groups.get(key);
      if (!group) {
        group = { ...g, inventories: new Set(), lines: [] };
        groups.set(key, group);
      }
      group.inventories.add(r.inventory_id);
      group.lines.push({ systemQty: num(r.system_qty), countedQty: num(r.counted_qty), unitCost: num(r.unit_cost), tolerancePct: num(r.tolerance_pct) });
    }

    const sorted = [...groups.values()].sort((a, b) =>
      groupBy === 'MONTH' ? (a.month ?? '').localeCompare(b.month ?? '') : a.label.localeCompare(b.label, 'pt') || (a.month ?? '').localeCompare(b.month ?? ''),
    );
    const rows = sorted.slice(0, ctx.limit).map((g) => ({
      label: g.label,
      ...(g.businessUnit !== undefined ? { businessUnit: g.businessUnit } : {}),
      month: g.month,
      monthLabel: g.month ? monthLabel(g.month) : null,
      inventories: g.inventories.size,
      ...accuracyOf(g.lines, useTolerance),
    }));
    const overall = accuracyOf(
      sorted.flatMap((g) => g.lines),
      useTolerance,
    );
    const inventories = new Set(raw.map((r) => r.inventory_id)).size;

    const groupColumns: ReportColumn[] =
      groupBy === 'MONTH'
        ? [{ key: 'label', label: 'Mês', width: 2 }]
        : [
            { key: 'label', label: groupBy === 'BUSINESS_UNIT' ? 'Unidade de Negócio' : 'Ponto de stock', width: 3 },
            ...(groupBy === 'STOCK_POINT' ? [{ key: 'businessUnit', label: 'UN', width: 2 }] : []),
            { key: 'monthLabel', label: 'Mês', width: 2 },
          ];

    return {
      columns: [
        ...groupColumns,
        { key: 'inventories', label: 'Inventários', type: 'integer', total: 'sum' },
        { key: 'lines', label: 'Linhas contadas', type: 'integer', total: 'sum' },
        { key: 'accurate', label: useTolerance ? 'Dentro da tolerância' : 'Sem diferença', type: 'integer', total: 'sum' },
        { key: 'withDifference', label: useTolerance ? 'Fora da tolerância' : 'Com diferença', type: 'integer', total: 'sum' },
        { key: 'accuracyPct', label: 'Exatidão (%)', type: 'percent', decimals: 1 },
        { key: 'systemValue', label: 'Valor do sistema', type: 'money', total: 'sum' },
        { key: 'absDifferenceValue', label: 'Diferenças (valor abs.)', type: 'money', total: 'sum' },
        { key: 'valueAccuracyPct', label: 'Exatidão em valor (%)', type: 'percent', decimals: 1 },
      ],
      rows,
      totals: { label: 'Total', inventories, ...overall },
      ...(groupBy === 'MONTH'
        ? { chart: { type: 'line' as const, x: 'label', series: [{ key: 'accuracyPct', label: 'Exatidão (%)' }] } }
        : {
            matrix: {
              rowKey: 'label',
              rowLabel: groupBy === 'BUSINESS_UNIT' ? 'UN \\ Mês' : 'Ponto \\ Mês',
              columnKey: 'monthLabel',
              valueKey: 'accuracyPct',
              valueType: 'percent' as const,
            },
          }),
      kpis: [
        { label: 'Exatidão global', value: overall.accuracyPct ?? '—', type: 'percent' },
        { label: 'Exatidão em valor', value: overall.valueAccuracyPct ?? '—', type: 'percent' },
        { label: 'Inventários', value: inventories, type: 'integer' },
        { label: 'Linhas contadas', value: overall.lines, type: 'integer' },
        { label: useTolerance ? 'Linhas fora da tolerância' : 'Linhas com diferença', value: overall.withDifference, type: 'integer' },
      ],
    };
  },
};
