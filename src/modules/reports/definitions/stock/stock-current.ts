import { Prisma } from '@prisma/client';
import type { ReportColumn, ReportDefinition, ReportResult } from '../../domain/report-definition';
import { num, pointIds, productConditions, round, share } from '../report-sql';

interface Row {
  business_unit_id: string;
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
  cost_price: number;
}

/**
 * Stock Atual por Ponto (UC-S12): quantidade, reservado, disponível e valor (quantidade × custo
 * atual do produto — a mesma regra do UC-S06) por produto e ponto, ou agregado por produto,
 * categoria ou UN.
 */
export const stockCurrentReport: ReportDefinition = {
  key: 'stock-current',
  theme: 'STOCK',
  title: 'Stock Atual por Ponto',
  description:
    'Quantidade, reservado, disponível e valor por produto e ponto de stock. Valor = quantidade × custo atual do produto (como no ecrã de Stock).',
  filters: {
    categories: true,
    products: true,
    groupBy: { options: ['STOCK_POINT', 'PRODUCT', 'CATEGORY', 'BUSINESS_UNIT'], default: 'STOCK_POINT' },
    params: [{ key: 'onlyWithStock', label: 'Só linhas com stock', type: 'boolean', default: true, help: 'Oculta produtos com quantidade zero' }],
  },
  async run({ prisma, scope, filters, limit }): Promise<ReportResult> {
    const onlyWithStock = filters.params?.onlyWithStock !== false;
    const rows = await prisma.$queryRaw<Row[]>`
      SELECT bu.id AS business_unit_id, bu.name AS business_unit_name, sp.id AS stock_point_id, sp.name AS stock_point_name,
             p.id AS product_id, p.sku, p.name AS product_name, c.name AS category_name, u.code AS unit_code,
             sb.quantity::float8 AS quantity, sb.reserved::float8 AS reserved,
             COALESCE(sb."minStock", p."defaultMinStock")::float8 AS min_stock, p."costPrice"::float8 AS cost_price
      FROM stock_balances sb
      JOIN products p ON p.id = sb."productId"
      JOIN categories c ON c.id = p."categoryId"
      JOIN units_of_measure u ON u.id = p."unitOfMeasureId"
      JOIN stock_points sp ON sp.id = sb."stockPointId"
      JOIN business_units bu ON bu.id = sp."businessUnitId"
      WHERE sb."organizationId" = ${scope.organizationId}::uuid AND sb."stockPointId" = ANY(${pointIds(scope)})
        ${onlyWithStock ? Prisma.sql`AND sb.quantity <> 0` : Prisma.empty}
        ${productConditions(filters)}
      ORDER BY bu.name, sp.name, p.name, p.sku`;

    const detail = rows.map((r) => ({
      ...r,
      available: round(num(r.quantity) - num(r.reserved), 3),
      value: round(num(r.quantity) * num(r.cost_price)),
    }));
    const totalValue = detail.reduce((s, r) => s + r.value, 0);
    const outCount = detail.filter((r) => r.quantity <= 0).length;
    const lowCount = detail.filter((r) => r.quantity > 0 && r.quantity <= r.min_stock).length;
    const kpis: ReportResult['kpis'] = [
      { label: 'Valor total', value: round(totalValue), type: 'money' },
      { label: 'Produtos', value: new Set(detail.map((r) => r.product_id)).size, type: 'integer' },
      { label: 'Pontos de stock', value: new Set(detail.map((r) => r.stock_point_id)).size, type: 'integer' },
      { label: 'Linhas sem stock / baixo', value: `${outCount} / ${lowCount}` },
    ];

    const quantityColumns: ReportColumn[] = [
      { key: 'quantity', label: 'Quantidade', type: 'number', total: 'sum' },
      { key: 'reserved', label: 'Reservado', type: 'number', total: 'sum' },
      { key: 'available', label: 'Disponível', type: 'number', total: 'sum' },
    ];

    switch (filters.groupBy) {
      case 'PRODUCT': {
        const map = new Map<string, Record<string, unknown> & { value: number }>();
        for (const r of detail) {
          const g = map.get(r.product_id) ?? {
            productId: r.product_id,
            sku: r.sku,
            productName: r.product_name,
            categoryName: r.category_name,
            unitCode: r.unit_code,
            pointCount: 0,
            quantity: 0,
            reserved: 0,
            available: 0,
            costPrice: r.cost_price,
            value: 0,
          };
          g.pointCount = num(g.pointCount) + 1;
          g.quantity = round(num(g.quantity) + r.quantity, 3);
          g.reserved = round(num(g.reserved) + r.reserved, 3);
          g.available = round(num(g.available) + r.available, 3);
          g.value = round(g.value + r.value);
          map.set(r.product_id, g);
        }
        const out = [...map.values()].sort((a, b) => b.value - a.value).slice(0, limit);
        return {
          columns: [
            { key: 'sku', label: 'SKU', width: 1 },
            { key: 'productName', label: 'Produto', width: 3, link: '/stock/{productId}' },
            { key: 'categoryName', label: 'Categoria', width: 2 },
            { key: 'unitCode', label: 'Un.', width: 0.6 },
            { key: 'pointCount', label: 'Pontos', type: 'integer', width: 0.8 },
            ...quantityColumns,
            { key: 'costPrice', label: 'Custo unitário', type: 'money' },
            { key: 'value', label: 'Valor', type: 'money', total: 'sum' },
          ],
          rows: out,
          kpis,
          chart: { type: 'bar', x: 'productName', series: [{ key: 'value', label: 'Valor' }], limit: 15 },
        };
      }
      case 'CATEGORY':
      case 'BUSINESS_UNIT': {
        const byCategory = filters.groupBy === 'CATEGORY';
        const map = new Map<string, { label: string; products: Set<string>; points: Set<string>; quantity: number; value: number }>();
        for (const r of detail) {
          const key = byCategory ? r.category_name : r.business_unit_id;
          const g = map.get(key) ?? { label: byCategory ? r.category_name : r.business_unit_name, products: new Set(), points: new Set(), quantity: 0, value: 0 };
          g.products.add(r.product_id);
          g.points.add(r.stock_point_id);
          g.quantity += r.quantity;
          g.value += r.value;
          map.set(key, g);
        }
        const out = [...map.values()]
          .sort((a, b) => b.value - a.value)
          .map((g) => ({
            label: g.label,
            productCount: g.products.size,
            pointCount: g.points.size,
            quantity: round(g.quantity, 3),
            value: round(g.value),
            share: share(g.value, totalValue),
          }));
        return {
          columns: [
            { key: 'label', label: byCategory ? 'Categoria' : 'Unidade de Negócio', width: 3 },
            { key: 'productCount', label: 'Produtos', type: 'integer' },
            { key: 'pointCount', label: 'Pontos', type: 'integer' },
            { key: 'quantity', label: 'Quantidade', type: 'number', total: 'sum' },
            { key: 'value', label: 'Valor', type: 'money', total: 'sum' },
            { key: 'share', label: '% do valor', type: 'percent', total: 'sum' },
          ],
          rows: out.slice(0, limit),
          kpis,
          chart: { type: byCategory ? 'bar' : 'pie', x: 'label', series: [{ key: 'value', label: 'Valor' }], limit: 15 },
        };
      }
      default:
        return {
          columns: [
            { key: 'businessUnitName', label: 'UN', width: 1.4 },
            { key: 'stockPointName', label: 'Ponto de stock', width: 2 },
            { key: 'sku', label: 'SKU', width: 1 },
            { key: 'productName', label: 'Produto', width: 3, link: '/stock/{productId}' },
            { key: 'categoryName', label: 'Categoria', width: 1.6 },
            { key: 'unitCode', label: 'Un.', width: 0.6 },
            ...quantityColumns,
            { key: 'costPrice', label: 'Custo unitário', type: 'money' },
            { key: 'value', label: 'Valor', type: 'money', total: 'sum' },
          ],
          rows: detail.slice(0, limit).map((r) => ({
            businessUnitName: r.business_unit_name,
            stockPointId: r.stock_point_id,
            stockPointName: r.stock_point_name,
            productId: r.product_id,
            sku: r.sku,
            productName: r.product_name,
            categoryName: r.category_name,
            unitCode: r.unit_code,
            quantity: r.quantity,
            reserved: r.reserved,
            available: r.available,
            costPrice: r.cost_price,
            value: r.value,
          })),
          // Totais sobre todas as linhas (mesmo quando o ecrã é limitado)
          totals: {
            quantity: round(detail.reduce((s, r) => s + r.quantity, 0), 3),
            reserved: round(detail.reduce((s, r) => s + r.reserved, 0), 3),
            available: round(detail.reduce((s, r) => s + r.available, 0), 3),
            value: round(totalValue),
          },
          kpis,
        };
    }
  },
};
