import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@/shared/infrastructure/database/prisma.service';
import { EXPIRY_KPI_WINDOWS, ExpirySort } from '../domain/expiry-policy';
import { ExpiryKpis, ExpiryLotFilter, ExpiryLotRow, IExpiryRepository } from '../domain/expiry-repository.interface';

const money = (n: number) => Math.round(n * 100) / 100;

const ORDER_BY: Record<ExpirySort, string> = {
  expiry: 'l."expiryDate"',
  value: '(l.quantity * p."costPrice")',
  quantity: 'l.quantity',
  product: 'p.name',
};

interface LotSqlRow {
  id: string;
  lot_number: string;
  expiry_date: Date;
  days: number;
  quantity: number;
  value: number;
  on_promotion: boolean;
  point_id: string;
  point_code: string;
  point_name: string;
  bu_id: string;
  bu_code: string;
  bu_name: string;
  product_id: string;
  sku: string;
  product_name: string;
  unit_code: string;
  cost_price: number;
  alert_days: number;
  category_name: string;
}

/**
 * UC-S11 Validades — lotes calculados na leitura (sem job noturno). As datas são comparadas com
 * CURRENT_DATE na base de dados, a mesma referência do indicador do dashboard.
 */
@Injectable()
export class ExpiryPrismaRepository implements IExpiryRepository {
  constructor(private readonly prisma: PrismaService) {}

  private conditions(f: ExpiryLotFilter): Prisma.Sql {
    const conds: Prisma.Sql[] = [
      Prisma.sql`l."organizationId" = ${f.organizationId}::uuid`,
      Prisma.sql`l."stockPointId" = ANY(${f.scopeIds}::uuid[])`,
      Prisma.sql`l.quantity > 0`,
    ];
    if (f.window.min !== undefined) conds.push(Prisma.sql`l."expiryDate" >= CURRENT_DATE + ${f.window.min}::int`);
    if (f.window.max === 'PRODUCT') conds.push(Prisma.sql`l."expiryDate" <= CURRENT_DATE + p."expiryAlertDays"`);
    else if (f.window.max !== undefined) conds.push(Prisma.sql`l."expiryDate" <= CURRENT_DATE + ${f.window.max}::int`);
    if (f.search) {
      const like = `%${f.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      conds.push(Prisma.sql`(p.name ILIKE ${like} OR p.sku ILIKE ${like} OR l."lotNumber" ILIKE ${like})`);
    }
    if (f.categoryId) conds.push(Prisma.sql`(p."categoryId" = ${f.categoryId}::uuid OR c."parentId" = ${f.categoryId}::uuid)`);
    if (f.onPromotion !== undefined) conds.push(Prisma.sql`l."onPromotion" = ${f.onPromotion}`);
    return Prisma.join(conds, ' AND ');
  }

  async list(f: ExpiryLotFilter): Promise<{ items: ExpiryLotRow[]; total: number }> {
    if (!f.scopeIds.length) return { items: [], total: 0 };
    const from = Prisma.sql`
      FROM stock_lots l
      JOIN products p ON p.id = l."productId"
      JOIN categories c ON c.id = p."categoryId"
      JOIN units_of_measure u ON u.id = p."unitOfMeasureId"
      JOIN stock_points sp ON sp.id = l."stockPointId"
      JOIN business_units bu ON bu.id = sp."businessUnitId"
      WHERE ${this.conditions(f)}`;
    const direction = f.order === 'desc' ? 'DESC' : 'ASC';
    const orderBy = Prisma.raw(`${ORDER_BY[f.sort]} ${direction}, l."expiryDate" ASC, p.name ASC, l."lotNumber" ASC`);
    const [rows, [count]] = await Promise.all([
      this.prisma.$queryRaw<LotSqlRow[]>`
        SELECT l.id, l."lotNumber" AS lot_number, l."expiryDate" AS expiry_date,
               (l."expiryDate" - CURRENT_DATE)::int AS days,
               l.quantity::float8 AS quantity, (l.quantity * p."costPrice")::float8 AS value, l."onPromotion" AS on_promotion,
               sp.id AS point_id, sp.code AS point_code, sp.name AS point_name,
               bu.id AS bu_id, bu.code AS bu_code, bu.name AS bu_name,
               p.id AS product_id, p.sku, p.name AS product_name, u.code AS unit_code,
               p."costPrice"::float8 AS cost_price, p."expiryAlertDays" AS alert_days, c.name AS category_name
        ${from}
        ORDER BY ${orderBy}
        LIMIT ${f.pageSize} OFFSET ${(f.page - 1) * f.pageSize}`,
      this.prisma.$queryRaw<{ total: number }[]>`SELECT COUNT(*)::int AS total ${from}`,
    ]);
    return {
      total: count?.total ?? 0,
      items: rows.map((r) => ({
        id: r.id,
        lotNumber: r.lot_number,
        expiryDate: r.expiry_date,
        daysToExpire: r.days,
        quantity: r.quantity,
        value: money(r.value),
        onPromotion: r.on_promotion,
        stockPoint: { id: r.point_id, code: r.point_code, name: r.point_name },
        businessUnit: { id: r.bu_id, code: r.bu_code, name: r.bu_name },
        product: {
          id: r.product_id,
          sku: r.sku,
          name: r.product_name,
          unitCode: r.unit_code,
          costPrice: r.cost_price,
          expiryAlertDays: r.alert_days,
          categoryName: r.category_name,
        },
      })),
    };
  }

  async kpis(organizationId: string, scopeIds: string[]): Promise<ExpiryKpis> {
    const empty = { count: 0, value: 0 };
    if (!scopeIds.length) return { expired: empty, expiring7: empty, expiring30: empty, valueAtRisk: 0 };
    const [r] = await this.prisma.$queryRaw<
      { expired_count: number; expired_value: number; soon_count: number; soon_value: number; month_count: number; month_value: number }[]
    >`
      SELECT
        COUNT(*) FILTER (WHERE l."expiryDate" < CURRENT_DATE)::int AS expired_count,
        COALESCE(SUM(l.quantity * p."costPrice") FILTER (WHERE l."expiryDate" < CURRENT_DATE), 0)::float8 AS expired_value,
        COUNT(*) FILTER (WHERE l."expiryDate" BETWEEN CURRENT_DATE AND CURRENT_DATE + ${EXPIRY_KPI_WINDOWS.soon}::int)::int AS soon_count,
        COALESCE(SUM(l.quantity * p."costPrice") FILTER (WHERE l."expiryDate" BETWEEN CURRENT_DATE AND CURRENT_DATE + ${EXPIRY_KPI_WINDOWS.soon}::int), 0)::float8 AS soon_value,
        COUNT(*) FILTER (WHERE l."expiryDate" BETWEEN CURRENT_DATE AND CURRENT_DATE + ${EXPIRY_KPI_WINDOWS.month}::int)::int AS month_count,
        COALESCE(SUM(l.quantity * p."costPrice") FILTER (WHERE l."expiryDate" BETWEEN CURRENT_DATE AND CURRENT_DATE + ${EXPIRY_KPI_WINDOWS.month}::int), 0)::float8 AS month_value
      FROM stock_lots l
      JOIN products p ON p.id = l."productId"
      WHERE l."organizationId" = ${organizationId}::uuid AND l."stockPointId" = ANY(${scopeIds}::uuid[]) AND l.quantity > 0`;
    return {
      expired: { count: r?.expired_count ?? 0, value: money(r?.expired_value ?? 0) },
      expiring7: { count: r?.soon_count ?? 0, value: money(r?.soon_value ?? 0) },
      expiring30: { count: r?.month_count ?? 0, value: money(r?.month_value ?? 0) },
      valueAtRisk: money((r?.expired_value ?? 0) + (r?.month_value ?? 0)),
    };
  }

  async findLot(organizationId: string, id: string) {
    return this.prisma.stockLot.findFirst({
      where: { id, organizationId },
      select: { id: true, stockPointId: true, productId: true, lotNumber: true, onPromotion: true },
    });
  }

  async setPromotion(organizationId: string, id: string, onPromotion: boolean): Promise<void> {
    // Informativo: não altera quantidades (o stock só muda pelo StockLedger).
    await this.prisma.stockLot.updateMany({ where: { id, organizationId }, data: { onPromotion } });
  }
}
