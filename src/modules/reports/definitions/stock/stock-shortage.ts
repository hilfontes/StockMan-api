import { Prisma } from '@prisma/client';
import { suggestedQuantity } from '@/modules/replenishment/domain/replenishment-rules';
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
  reserved: number;
  min_stock: number;
  max_stock: number | null;
  cost_price: number;
  incoming: number;
  daily: number;
  out_since: Date | null;
  alert_since: Date | null;
  factors: number[] | null;
}

const DAY_MS = 86_400_000;
const CONSUMPTION_TYPES = Prisma.sql`('TRANSFER_SHIPMENT','ADJUSTMENT','SALE')`;

/** Dias inteiros decorridos desde `since` (null quando desconhecido). */
export function daysSince(since: Date | null, now: Date): number | null {
  if (!since) return null;
  return Math.max(0, Math.floor((now.getTime() - new Date(since).getTime()) / DAY_MS));
}

/**
 * Produtos em Rutura e Stock Baixo (UC-S12): pares produto/ponto Sem Stock (≤ 0) ou Baixo
 * (≤ mínimo), com dias em rutura, a receber, consumo médio e quantidade sugerida (UC-S11).
 */
export const stockShortageReport: ReportDefinition = {
  key: 'stock-shortage',
  theme: 'STOCK',
  title: 'Produtos em Rutura e Stock Baixo',
  description:
    'Produtos Sem Stock (≤ 0) ou com stock Baixo (≤ mínimo) por ponto, com dias em rutura (desde o último saldo positivo nos movimentos; para Baixo, desde a abertura do alerta de reposição), a receber e quantidade sugerida = Máximo − (Stock + A receber), ou 2 × Mínimo sem máximo, arredondada à embalagem.',
  filters: {
    categories: true,
    products: true,
    params: [
      {
        key: 'level',
        label: 'Estado',
        type: 'select',
        default: 'ALL',
        options: [
          { value: 'ALL', label: 'Sem stock e baixo' },
          { value: 'OUT', label: 'Só sem stock' },
          { value: 'LOW', label: 'Só stock baixo' },
        ],
      },
    ],
  },
  async run({ prisma, scope, filters, limit }): Promise<ReportResult> {
    const level = String(filters.params?.level ?? 'ALL');
    const levelSql =
      level === 'OUT'
        ? Prisma.sql`AND sb.quantity <= 0`
        : level === 'LOW'
          ? Prisma.sql`AND sb.quantity > 0 AND sb.quantity <= COALESCE(sb."minStock", p."defaultMinStock")`
          : Prisma.sql`AND (sb.quantity <= 0 OR sb.quantity <= COALESCE(sb."minStock", p."defaultMinStock"))`;
    const ids = pointIds(scope);

    const raw = await prisma.$queryRaw<Row[]>`
      SELECT bu.name AS business_unit_name, sp.id AS stock_point_id, sp.name AS stock_point_name,
             p.id AS product_id, p.sku, p.name AS product_name, c.name AS category_name, u.code AS unit_code,
             sb.quantity::float8 AS quantity, sb.reserved::float8 AS reserved,
             COALESCE(sb."minStock", p."defaultMinStock")::float8 AS min_stock,
             COALESCE(sb."maxStock", p."defaultMaxStock")::float8 AS max_stock,
             p."costPrice"::float8 AS cost_price,
             (COALESCE((
                SELECT SUM(COALESCE(tl."shippedQty", tl."approvedQty", tl."requestedQty"))
                FROM transfer_lines tl JOIN transfers t ON t.id = tl."transferId"
                WHERE t.status = 'SHIPPED' AND t."destinationStockPointId" = sp.id AND tl."productId" = p.id), 0)
              + COALESCE((
                SELECT SUM(COALESCE(rl."expectedQty", rl.quantity))
                FROM supplier_receipt_lines rl JOIN supplier_receipts r ON r.id = rl."receiptId"
                WHERE r.status = 'EXPECTED' AND r."stockPointId" = sp.id AND rl."productId" = p.id), 0))::float8 AS incoming,
             COALESCE((
                SELECT SUM(mv.quantity) / ${CONSUMPTION_WINDOW_DAYS}::float8 FROM stock_movements mv
                WHERE mv."stockPointId" = sp.id AND mv."productId" = p.id AND mv.direction = 'OUT'
                  AND mv.type IN ${CONSUMPTION_TYPES}
                  AND mv."createdAt" >= NOW() - make_interval(days => ${CONSUMPTION_WINDOW_DAYS}::int)), 0)::float8 AS daily,
             CASE WHEN sb.quantity <= 0 THEN (
                SELECT MIN(m."createdAt") FROM stock_movements m
                WHERE m."stockPointId" = sp.id AND m."productId" = p.id
                  AND m."createdAt" > COALESCE((
                    SELECT MAX(m2."createdAt") FROM stock_movements m2
                    WHERE m2."stockPointId" = sp.id AND m2."productId" = p.id AND m2."balanceAfter" > 0), '-infinity'::timestamp)
             ) END AS out_since,
             (SELECT MIN(a."openedAt") FROM replenishment_alerts a
              WHERE a."stockPointId" = sp.id AND a."productId" = p.id AND a.status <> 'CLOSED') AS alert_since,
             ARRAY(SELECT pk.factor::float8 FROM product_packagings pk WHERE pk."productId" = p.id) AS factors
      FROM stock_balances sb
      JOIN products p ON p.id = sb."productId"
      JOIN categories c ON c.id = p."categoryId"
      JOIN units_of_measure u ON u.id = p."unitOfMeasureId"
      JOIN stock_points sp ON sp.id = sb."stockPointId"
      JOIN business_units bu ON bu.id = sp."businessUnitId"
      WHERE sb."organizationId" = ${scope.organizationId}::uuid AND sb."stockPointId" = ANY(${ids})
        AND p.status = 'ACTIVE' AND sp.status = 'ACTIVE'
        ${levelSql}
        ${productConditions(filters)}
      ORDER BY (sb.quantity <= 0) DESC, bu.name, sp.name, p.name
      LIMIT ${limit}`;

    const now = new Date();
    const rows = raw.map((r) => {
      const quantity = num(r.quantity);
      const out = quantity <= 0;
      const since = out ? (r.out_since ?? r.alert_since) : r.alert_since;
      const suggested = suggestedQuantity({
        quantity,
        incoming: num(r.incoming),
        minStock: num(r.min_stock),
        maxStock: numOrNull(r.max_stock),
        packagingFactors: (r.factors ?? []).map(num),
      });
      return {
        businessUnitName: r.business_unit_name,
        stockPointId: r.stock_point_id,
        stockPointName: r.stock_point_name,
        productId: r.product_id,
        sku: r.sku,
        productName: r.product_name,
        categoryName: r.category_name,
        unitCode: r.unit_code,
        status: out ? 'Sem stock' : 'Baixo',
        quantity,
        minStock: num(r.min_stock),
        maxStock: numOrNull(r.max_stock),
        incoming: num(r.incoming),
        dailyConsumption: round(num(r.daily), 3),
        since,
        days: daysSince(since, now),
        suggestedQty: suggested,
        suggestedValue: round(suggested * num(r.cost_price)),
        outCount: out ? 1 : 0,
        lowCount: out ? 0 : 1,
      };
    });
    const outRows = rows.filter((r) => r.outCount);

    return {
      columns: [
        { key: 'businessUnitName', label: 'UN', width: 1.3 },
        { key: 'stockPointName', label: 'Ponto de stock', width: 1.8 },
        { key: 'sku', label: 'SKU', width: 1 },
        { key: 'productName', label: 'Produto', width: 2.6, link: '/stock/{productId}' },
        { key: 'categoryName', label: 'Categoria', width: 1.4 },
        { key: 'unitCode', label: 'Un.', width: 0.6 },
        { key: 'status', label: 'Estado', width: 1 },
        { key: 'quantity', label: 'Stock', type: 'number' },
        { key: 'minStock', label: 'Mínimo', type: 'number' },
        { key: 'maxStock', label: 'Máximo', type: 'number' },
        { key: 'incoming', label: 'A receber', type: 'number' },
        { key: 'dailyConsumption', label: 'Consumo/dia', type: 'number' },
        { key: 'since', label: 'Desde', type: 'date' },
        { key: 'days', label: 'Dias', type: 'integer', total: 'avg' },
        { key: 'suggestedQty', label: 'Qtd. sugerida', type: 'number', total: 'sum' },
        { key: 'suggestedValue', label: 'Valor sugerido', type: 'money', total: 'sum' },
      ],
      rows,
      kpis: [
        { label: 'Sem stock', value: outRows.length, type: 'integer' },
        { label: 'Stock baixo', value: rows.length - outRows.length, type: 'integer' },
        {
          label: 'Média de dias em rutura',
          value: outRows.length ? round(outRows.reduce((s, r) => s + (r.days ?? 0), 0) / outRows.length, 1) : 0,
          type: 'number',
        },
        { label: 'Valor da reposição sugerida', value: round(rows.reduce((s, r) => s + r.suggestedValue, 0)), type: 'money' },
      ],
      chart: {
        type: 'stacked-bar',
        x: 'stockPointName',
        series: [
          { key: 'outCount', label: 'Sem stock' },
          { key: 'lowCount', label: 'Stock baixo' },
        ],
        limit: 20,
      },
      notes: [
        'Dias: Sem stock — desde o primeiro movimento após o último saldo positivo; Baixo — desde a abertura do alerta de reposição.',
        `Consumo médio diário: saídas por remessa e ajustes dos últimos ${CONSUMPTION_WINDOW_DAYS} dias ÷ ${CONSUMPTION_WINDOW_DAYS}.`,
      ],
    };
  },
};
