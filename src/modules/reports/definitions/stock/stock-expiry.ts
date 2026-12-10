import { Prisma } from '@prisma/client';
import type { ReportDefinition, ReportResult } from '../../domain/report-definition';
import { num, pointIds, productConditions, round, scopeToday } from '../report-sql';

interface Row {
  business_unit_name: string;
  stock_point_id: string;
  stock_point_name: string;
  product_id: string;
  sku: string;
  product_name: string;
  category_name: string;
  unit_code: string;
  lot_number: string;
  expiry_date: Date;
  days_left: number;
  quantity: number;
  cost_price: number;
  on_promotion: boolean;
}

/** Validades (UC-S12): lotes com stock a expirar nos próximos N dias e/ou já expirados, com valor. */
export const stockExpiryReport: ReportDefinition = {
  key: 'stock-expiry',
  theme: 'STOCK',
  title: 'Validades',
  description: 'Lotes com stock a expirar nos próximos N dias e lotes já expirados, com quantidade e valor (quantidade × custo atual).',
  filters: {
    categories: true,
    products: true,
    params: [
      { key: 'days', label: 'A expirar nos próximos (dias)', type: 'integer', default: 30, min: 0, max: 730 },
      { key: 'includeExpired', label: 'Incluir lotes expirados', type: 'boolean', default: true },
    ],
  },
  async run({ prisma, scope, filters, limit }): Promise<ReportResult> {
    const days = num(filters.params?.days ?? 30);
    const includeExpired = filters.params?.includeExpired !== false;
    const today = scopeToday(scope);

    const raw = await prisma.$queryRaw<Row[]>`
      SELECT bu.name AS business_unit_name, sp.id AS stock_point_id, sp.name AS stock_point_name,
             p.id AS product_id, p.sku, p.name AS product_name, c.name AS category_name, u.code AS unit_code,
             l."lotNumber" AS lot_number, l."expiryDate" AS expiry_date, (l."expiryDate" - ${today}::date)::int AS days_left,
             l.quantity::float8 AS quantity, p."costPrice"::float8 AS cost_price, l."onPromotion" AS on_promotion
      FROM stock_lots l
      JOIN products p ON p.id = l."productId"
      JOIN categories c ON c.id = p."categoryId"
      JOIN units_of_measure u ON u.id = p."unitOfMeasureId"
      JOIN stock_points sp ON sp.id = l."stockPointId"
      JOIN business_units bu ON bu.id = sp."businessUnitId"
      WHERE l."organizationId" = ${scope.organizationId}::uuid AND l."stockPointId" = ANY(${pointIds(scope)})
        AND l.quantity > 0
        AND l."expiryDate" <= ${today}::date + ${days}::int
        ${includeExpired ? Prisma.empty : Prisma.sql`AND l."expiryDate" >= ${today}::date`}
        ${productConditions(filters)}
      ORDER BY l."expiryDate", p.name, sp.name
      LIMIT ${limit}`;

    let expiredValue = 0;
    let expiringValue = 0;
    let expiredLots = 0;
    const rows = raw.map((r) => {
      const value = round(num(r.quantity) * num(r.cost_price));
      const expired = r.days_left < 0;
      if (expired) {
        expiredValue += value;
        expiredLots++;
      } else expiringValue += value;
      return {
        businessUnitName: r.business_unit_name,
        stockPointId: r.stock_point_id,
        stockPointName: r.stock_point_name,
        productId: r.product_id,
        sku: r.sku,
        productName: r.product_name,
        categoryName: r.category_name,
        unitCode: r.unit_code,
        lotNumber: r.lot_number,
        expiryDate: r.expiry_date,
        daysLeft: r.days_left,
        state: expired ? 'Expirado' : 'A expirar',
        quantity: num(r.quantity),
        costPrice: num(r.cost_price),
        value,
        onPromotion: r.on_promotion ? 'Sim' : 'Não',
        expiredValue: expired ? value : 0,
        expiringValue: expired ? 0 : value,
      };
    });

    return {
      columns: [
        { key: 'businessUnitName', label: 'UN', width: 1.3 },
        { key: 'stockPointName', label: 'Ponto de stock', width: 1.8 },
        { key: 'sku', label: 'SKU', width: 1 },
        { key: 'productName', label: 'Produto', width: 2.6, link: '/stock/{productId}' },
        { key: 'lotNumber', label: 'Lote', width: 1.2 },
        { key: 'expiryDate', label: 'Validade', type: 'date' },
        { key: 'daysLeft', label: 'Dias', type: 'integer' },
        { key: 'state', label: 'Estado', width: 1 },
        { key: 'quantity', label: 'Quantidade', type: 'number', total: 'sum' },
        { key: 'unitCode', label: 'Un.', width: 0.6 },
        { key: 'costPrice', label: 'Custo unitário', type: 'money' },
        { key: 'value', label: 'Valor', type: 'money', total: 'sum' },
        { key: 'onPromotion', label: 'Em promoção', width: 0.9 },
      ],
      rows,
      kpis: [
        { label: 'Lotes expirados', value: expiredLots, type: 'integer' },
        { label: 'Valor expirado', value: round(expiredValue), type: 'money' },
        { label: `Lotes a expirar (${days} dias)`, value: rows.length - expiredLots, type: 'integer' },
        { label: 'Valor a expirar', value: round(expiringValue), type: 'money' },
      ],
      chart: {
        type: 'stacked-bar',
        x: 'stockPointName',
        series: [
          { key: 'expiredValue', label: 'Expirado' },
          { key: 'expiringValue', label: 'A expirar' },
        ],
        limit: 20,
      },
      notes: [`Dias até à validade contados a partir de hoje (${scope.timeZone}); negativo = expirado.`],
    };
  },
};
