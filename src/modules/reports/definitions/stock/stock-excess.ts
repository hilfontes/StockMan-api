import { Prisma } from '@prisma/client';
import { CONSUMPTION_WINDOW_DAYS } from '@/modules/stock/domain/stock-status';
import type { ReportDefinition, ReportResult } from '../../domain/report-definition';
import { num, numOrNull, pointIds, productConditions, round } from '../report-sql';

interface Row {
  business_unit_name: string;
  stock_point_id: string;
  stock_point_name: string;
  product_id: string;
  sku: string;
  product_name: string;
  category_name: string;
  unit_code: string;
  quantity: number;
  available: number;
  max_stock: number | null;
  cost_price: number;
  daily: number;
  coverage: number | null;
  last_out: Date | null;
  idle_days: number | null;
}

const CONSUMPTION_TYPES = Prisma.sql`('TRANSFER_SHIPMENT','ADJUSTMENT','SALE')`;

/** Motivos por que uma linha é excesso/stock parado (função pura). */
export function excessReasons(
  r: { idleDays: number | null; coverage: number | null; quantity: number; maxStock: number | null },
  idleLimit: number,
  coverageLimit: number,
): { idle: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const idle = r.idleDays !== null && r.idleDays >= idleLimit;
  if (idle) reasons.push(`Sem saídas há ${r.idleDays} dias`);
  if (r.coverage !== null && r.coverage > coverageLimit) reasons.push(`Cobertura de ${Math.round(r.coverage)} dias`);
  if (r.maxStock !== null && r.quantity > r.maxStock) reasons.push('Acima do máximo');
  return { idle, reasons };
}

/**
 * Excesso e Stock Parado (UC-S12): produtos com stock sem saídas há N dias e/ou com cobertura
 * acima de X dias (disponível ÷ consumo médio diário) ou acima do máximo.
 */
export const stockExcessReport: ReportDefinition = {
  key: 'stock-excess',
  theme: 'STOCK',
  title: 'Excesso e Stock Parado',
  description:
    'Produtos com stock sem saídas há N dias (stock parado) e produtos com cobertura acima de X dias (disponível ÷ consumo médio diário dos últimos 30 dias) ou acima do stock máximo.',
  filters: {
    categories: true,
    products: true,
    params: [
      { key: 'idleDays', label: 'Dias sem saídas', type: 'integer', default: 60, min: 1, max: 3650 },
      { key: 'coverageDays', label: 'Cobertura superior a (dias)', type: 'integer', default: 45, min: 1, max: 3650 },
      {
        key: 'criteria',
        label: 'Mostrar',
        type: 'select',
        default: 'ALL',
        options: [
          { value: 'ALL', label: 'Parado e excesso' },
          { value: 'IDLE', label: 'Só stock parado' },
          { value: 'EXCESS', label: 'Só excesso de cobertura / máximo' },
        ],
      },
    ],
  },
  async run({ prisma, scope, filters, limit }): Promise<ReportResult> {
    const idleLimit = num(filters.params?.idleDays ?? 60);
    const coverageLimit = num(filters.params?.coverageDays ?? 45);
    const criteria = String(filters.params?.criteria ?? 'ALL');
    const idleCond = Prisma.sql`x.idle_days >= ${idleLimit}`;
    const excessCond = Prisma.sql`(x.coverage > ${coverageLimit} OR (x.max_stock IS NOT NULL AND x.quantity > x.max_stock))`;
    const where = criteria === 'IDLE' ? idleCond : criteria === 'EXCESS' ? excessCond : Prisma.sql`(${idleCond} OR ${excessCond})`;
    const ids = pointIds(scope);

    const raw = await prisma.$queryRaw<Row[]>`
      WITH mv AS (
        SELECT m."stockPointId", m."productId",
               MAX(m."createdAt") FILTER (WHERE m.direction = 'OUT' AND m.type <> 'REVERSAL') AS last_out,
               MIN(m."createdAt") AS first_movement,
               SUM(m.quantity) FILTER (WHERE m.direction = 'OUT' AND m.type IN ${CONSUMPTION_TYPES}
                 AND m."createdAt" >= NOW() - make_interval(days => ${CONSUMPTION_WINDOW_DAYS}::int)) / ${CONSUMPTION_WINDOW_DAYS}::float8 AS daily
        FROM stock_movements m
        WHERE m."organizationId" = ${scope.organizationId}::uuid AND m."stockPointId" = ANY(${ids})
        GROUP BY 1, 2
      ),
      x AS (
        SELECT bu.name AS business_unit_name, sp.id AS stock_point_id, sp.name AS stock_point_name,
               p.id AS product_id, p.sku, p.name AS product_name, c.name AS category_name, u.code AS unit_code,
               sb.quantity::float8 AS quantity, (sb.quantity - sb.reserved)::float8 AS available,
               COALESCE(sb."maxStock", p."defaultMaxStock")::float8 AS max_stock, p."costPrice"::float8 AS cost_price,
               COALESCE(mv.daily, 0)::float8 AS daily,
               CASE WHEN COALESCE(mv.daily, 0) > 0 THEN (GREATEST(sb.quantity - sb.reserved, 0) / mv.daily)::float8 END AS coverage,
               mv.last_out,
               FLOOR(EXTRACT(EPOCH FROM (NOW() - COALESCE(mv.last_out, mv.first_movement))) / 86400)::int AS idle_days
        FROM stock_balances sb
        JOIN products p ON p.id = sb."productId"
        JOIN categories c ON c.id = p."categoryId"
        JOIN units_of_measure u ON u.id = p."unitOfMeasureId"
        JOIN stock_points sp ON sp.id = sb."stockPointId"
        JOIN business_units bu ON bu.id = sp."businessUnitId"
        LEFT JOIN mv ON mv."stockPointId" = sb."stockPointId" AND mv."productId" = sb."productId"
        WHERE sb."organizationId" = ${scope.organizationId}::uuid AND sb."stockPointId" = ANY(${ids})
          AND sb.quantity > 0
          ${productConditions(filters)}
      )
      SELECT * FROM x WHERE ${where}
      ORDER BY x.quantity * x.cost_price DESC, x.product_name
      LIMIT ${limit}`;

    let idleValue = 0;
    let excessValue = 0;
    const rows = raw.map((r) => {
      const quantity = num(r.quantity);
      const coverage = numOrNull(r.coverage);
      const maxStock = numOrNull(r.max_stock);
      const { idle, reasons } = excessReasons({ idleDays: r.idle_days, coverage, quantity, maxStock }, idleLimit, coverageLimit);
      const value = round(quantity * num(r.cost_price));
      if (idle) idleValue += value;
      else excessValue += value;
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
        maxStock,
        dailyConsumption: round(num(r.daily), 3),
        coverage: coverage === null ? null : round(coverage, 1),
        lastOut: r.last_out,
        idleDays: r.idle_days,
        value,
        reason: reasons.join(' · '),
        idleValue: idle ? value : 0,
        excessValue: idle ? 0 : value,
      };
    });

    return {
      columns: [
        { key: 'businessUnitName', label: 'UN', width: 1.3 },
        { key: 'stockPointName', label: 'Ponto de stock', width: 1.8 },
        { key: 'sku', label: 'SKU', width: 1 },
        { key: 'productName', label: 'Produto', width: 2.6, link: '/stock/{productId}' },
        { key: 'categoryName', label: 'Categoria', width: 1.4 },
        { key: 'unitCode', label: 'Un.', width: 0.6 },
        { key: 'quantity', label: 'Stock', type: 'number', total: 'sum' },
        { key: 'maxStock', label: 'Máximo', type: 'number' },
        { key: 'dailyConsumption', label: 'Consumo/dia', type: 'number' },
        { key: 'coverage', label: 'Cobertura (dias)', type: 'number', decimals: 1 },
        { key: 'lastOut', label: 'Última saída', type: 'date' },
        { key: 'idleDays', label: 'Dias sem saídas', type: 'integer' },
        { key: 'value', label: 'Valor', type: 'money', total: 'sum' },
        { key: 'reason', label: 'Motivo', width: 2.2 },
      ],
      rows,
      kpis: [
        { label: 'Valor em stock parado', value: round(idleValue), type: 'money' },
        { label: 'Valor em excesso', value: round(excessValue), type: 'money' },
        { label: 'Linhas', value: rows.length, type: 'integer' },
      ],
      chart: {
        type: 'stacked-bar',
        x: 'stockPointName',
        series: [
          { key: 'idleValue', label: 'Stock parado' },
          { key: 'excessValue', label: 'Excesso' },
        ],
        limit: 20,
      },
      notes: [
        `Stock parado: sem movimentos de saída (exceto estornos) há ${idleLimit} dias ou mais (sem saídas: desde o primeiro movimento). Excesso: cobertura > ${coverageLimit} dias ou stock acima do máximo.`,
        `Cobertura = disponível ÷ consumo médio diário (saídas por remessa e ajustes dos últimos ${CONSUMPTION_WINDOW_DAYS} dias).`,
      ],
    };
  },
};
