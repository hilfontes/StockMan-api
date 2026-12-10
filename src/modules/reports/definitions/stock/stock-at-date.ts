import { Prisma } from '@prisma/client';
import type { ReportDefinition, ReportResult } from '../../domain/report-definition';
import { formatDayPt } from '../../domain/report-time';
import { costAt, num, productConditions, reportCutoff, round } from '../report-sql';
import { currentBalancesSql, reconstructedBalancesSql } from './stock-at-date-sql';

export interface StockAtDateRow {
  business_unit_name: string;
  stock_point_id: string;
  stock_point_name: string;
  product_id: string;
  sku: string;
  product_name: string;
  category_name: string;
  unit_code: string;
  quantity: number | null;
  unit_cost: number;
  last_movement: Date | null;
  current_quantity: number | null;
  current_cost: number;
}

/** Linhas do relatório a partir dos saldos reconstruídos (função pura, testada). */
export function buildStockAtDateRows(rows: StockAtDateRow[]) {
  return rows.map((r) => {
    const quantity = round(num(r.quantity), 3);
    const currentQuantity = round(num(r.current_quantity), 3);
    return {
      businessUnitName: r.business_unit_name,
      stockPointId: r.stock_point_id,
      stockPointName: r.stock_point_name,
      productId: r.product_id,
      sku: r.sku,
      productName: r.product_name,
      categoryName: r.category_name,
      unitCode: r.unit_code,
      quantity,
      unitCost: round(num(r.unit_cost), 4),
      value: round(quantity * num(r.unit_cost)),
      lastMovementAt: r.last_movement,
      currentQuantity,
      variation: round(currentQuantity - quantity, 3),
      currentValue: round(currentQuantity * num(r.current_cost)),
    };
  });
}

/**
 * Stock a uma Data (UC-S12, critério obrigatório): saldo de cada produto/ponto reconstruído a
 * partir dos movimentos (Σ entradas − Σ saídas até ao fim do dia, no fuso da aplicação),
 * valorizado ao custo em vigor nessa data, com comparação com o saldo atual.
 */
export const stockAtDateReport: ReportDefinition = {
  key: 'stock-at-date',
  theme: 'STOCK',
  title: 'Stock a uma Data',
  description:
    'Saldo por produto e ponto reconstruído a partir dos movimentos registados até ao fim do dia escolhido (Σ entradas − Σ saídas), valorizado ao custo em vigor nessa data e comparado com o saldo atual.',
  filters: {
    date: 'required',
    categories: true,
    products: true,
    params: [{ key: 'onlyWithStock', label: 'Só linhas com stock na data', type: 'boolean', default: true }],
  },
  async run(ctx): Promise<ReportResult> {
    const { prisma, scope, filters, limit } = ctx;
    const { date, cutoff } = reportCutoff(ctx);
    const onlyWithStock = filters.params?.onlyWithStock !== false;

    const raw = await prisma.$queryRaw<StockAtDateRow[]>`
      WITH q AS (${reconstructedBalancesSql(scope, cutoff)}),
           cur AS (${currentBalancesSql(scope)}),
           pairs AS (
             SELECT COALESCE(q."stockPointId", cur."stockPointId") AS "stockPointId",
                    COALESCE(q."productId", cur."productId") AS "productId",
                    q.quantity, q.last_movement, cur.quantity AS current_quantity
             FROM q FULL OUTER JOIN cur ON cur."stockPointId" = q."stockPointId" AND cur."productId" = q."productId"
           )
      SELECT bu.name AS business_unit_name, sp.id AS stock_point_id, sp.name AS stock_point_name,
             p.id AS product_id, p.sku, p.name AS product_name, c.name AS category_name, u.code AS unit_code,
             pairs.quantity::float8 AS quantity, ${costAt(cutoff)}::float8 AS unit_cost, pairs.last_movement,
             pairs.current_quantity::float8 AS current_quantity, p."costPrice"::float8 AS current_cost
      FROM pairs
      JOIN products p ON p.id = pairs."productId"
      JOIN categories c ON c.id = p."categoryId"
      JOIN units_of_measure u ON u.id = p."unitOfMeasureId"
      JOIN stock_points sp ON sp.id = pairs."stockPointId"
      JOIN business_units bu ON bu.id = sp."businessUnitId"
      WHERE TRUE ${productConditions(filters)}
        ${onlyWithStock ? Prisma.sql`AND COALESCE(pairs.quantity, 0) <> 0` : Prisma.sql`AND (pairs.quantity IS NOT NULL OR COALESCE(pairs.current_quantity, 0) <> 0)`}
      ORDER BY bu.name, sp.name, p.name, p.sku`;

    const rows = buildStockAtDateRows(raw);
    const sum = (key: 'value' | 'currentValue' | 'quantity' | 'currentQuantity' | 'variation', d = 2) =>
      round(rows.reduce((s, r) => s + r[key], 0), d);
    const value = sum('value');
    const currentValue = sum('currentValue');

    return {
      columns: [
        { key: 'businessUnitName', label: 'UN', width: 1.4 },
        { key: 'stockPointName', label: 'Ponto de stock', width: 2 },
        { key: 'sku', label: 'SKU', width: 1 },
        { key: 'productName', label: 'Produto', width: 3, link: '/stock/{productId}' },
        { key: 'categoryName', label: 'Categoria', width: 1.6 },
        { key: 'unitCode', label: 'Un.', width: 0.6 },
        { key: 'quantity', label: 'Quantidade na data', type: 'number', total: 'sum' },
        { key: 'unitCost', label: 'Custo na data', type: 'money' },
        { key: 'value', label: 'Valor na data', type: 'money', total: 'sum' },
        { key: 'lastMovementAt', label: 'Último movimento', type: 'datetime', width: 1.4 },
        { key: 'currentQuantity', label: 'Saldo atual', type: 'number', total: 'sum' },
        { key: 'variation', label: 'Variação desde a data', type: 'number', total: 'sum' },
      ],
      rows: rows.slice(0, limit),
      totals: {
        quantity: sum('quantity', 3),
        value,
        currentQuantity: sum('currentQuantity', 3),
        variation: sum('variation', 3),
      },
      kpis: [
        { label: `Valor em ${formatDayPt(date)}`, value, type: 'money' },
        { label: 'Valor atual (mesmas linhas)', value: currentValue, type: 'money' },
        { label: 'Variação de valor', value: round(currentValue - value), type: 'money' },
        { label: 'Linhas', value: rows.length, type: 'integer' },
      ],
      notes: [
        `Saldo reconstruído a partir dos movimentos registados até ao fim de ${formatDayPt(date)} (${scope.timeZone}): Σ entradas − Σ saídas. Valor = quantidade × custo em vigor nessa data.`,
      ],
    };
  },
};
