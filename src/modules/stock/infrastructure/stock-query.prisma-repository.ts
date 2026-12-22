import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@/shared/infrastructure/database/prisma.service';
import { ReplenishmentAlerts } from '@/shared/infrastructure/stock/replenishment-alerts';
import {
  CONSUMPTION_WINDOW_DAYS,
  EXCESS_COVERAGE_DAYS,
  StockStatus,
  WATCH_COVERAGE_DAYS,
  stockStatus,
} from '../domain/stock-status';
import {
  IStockQueryRepository,
  KardexSummary,
  LotRow,
  MovementFilter,
  MovementLedgerRow,
  MovementRow,
  PendingTransferCounts,
  PointValueRow,
  ProductPointStockRow,
  StockCounts,
  StockParameterInput,
  StockQueryFilter,
  StockRow,
  StockSortField,
} from '../domain/stock-query.repository.interface';

type BaseFilter = Omit<StockQueryFilter, 'tab' | 'sort' | 'order' | 'page' | 'pageSize'>;

/** Tipos de saída que contam como consumo (remessas expedidas + ajustes de quebra/consumo). */
const CONSUMPTION_TYPES = Prisma.raw(`('TRANSFER_SHIPMENT','ADJUSTMENT','SALE')`);
const WINDOW = Prisma.raw(`INTERVAL '${CONSUMPTION_WINDOW_DAYS} days'`);
const DIVISOR = Prisma.raw(`${CONSUMPTION_WINDOW_DAYS}.0`);

const STATUS_RANK = Prisma.raw(
  `CASE status WHEN 'OUT' THEN 0 WHEN 'LOW' THEN 1 WHEN 'WATCH' THEN 2 WHEN 'OK' THEN 3 ELSE 4 END`,
);

const SORT_SQL: Record<StockSortField, string> = {
  name: 'name',
  sku: 'sku',
  category: 'category_name',
  incoming: 'incoming',
  quantity: 'quantity',
  status: `CASE status WHEN 'OUT' THEN 0 WHEN 'LOW' THEN 1 WHEN 'WATCH' THEN 2 WHEN 'OK' THEN 3 ELSE 4 END`,
  price: 'cost_price',
  value: 'value',
  daysLeft: 'days_left',
  lastMovement: 'last_movement',
};

interface RawStockRow {
  product_id: string;
  sku: string;
  name: string;
  category_id: string;
  category_name: string;
  unit_code: string;
  stock_point_id: string | null;
  stock_point_name: string | null;
  business_unit_name: string | null;
  point_count: number;
  quantity: number;
  reserved: number;
  available: number;
  incoming: number;
  next_arrival: Date | null;
  min_stock: number;
  max_stock: number | null;
  cost_price: number;
  value: number;
  daily: number;
  days_left: number | null;
  next_expiry: Date | null;
  last_movement: Date | null;
  status: StockStatus;
  product_active: boolean;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * Consultas de leitura do stock (UC-S06 / UC-S07). Usa SQL nativo para agregar saldos,
 * trânsito, validades e consumo num único plano, sempre restrito aos pontos do âmbito.
 */
@Injectable()
export class StockQueryPrismaRepository implements IStockQueryRepository {
  constructor(private readonly prisma: PrismaService) {}

  private base(f: BaseFilter): Prisma.Sql {
    const ids = Prisma.sql`${f.stockPointIds}::uuid[]`;
    const grouped =
      f.grain === 'point'
        ? Prisma.sql`
          SELECT "productId", "stockPointId", 1 AS point_count, quantity, reserved, min_stock, max_stock,
                 incoming, next_arrival, next_expiry, daily, last_movement
          FROM pairs`
        : Prisma.sql`
          SELECT "productId", NULL::uuid AS "stockPointId", COUNT(*)::int AS point_count,
                 SUM(quantity) AS quantity, SUM(reserved) AS reserved, SUM(min_stock) AS min_stock,
                 CASE WHEN COUNT(max_stock) = COUNT(*) THEN SUM(max_stock) END AS max_stock,
                 SUM(incoming) AS incoming, MIN(next_arrival) AS next_arrival, MIN(next_expiry) AS next_expiry,
                 SUM(daily) AS daily, MAX(last_movement) AS last_movement
          FROM pairs GROUP BY "productId"`;

    const where: Prisma.Sql[] = [Prisma.sql`TRUE`];
    if (f.search) {
      const like = `%${escapeLike(f.search)}%`;
      where.push(Prisma.sql`(p.name ILIKE ${like} OR p.sku ILIKE ${like}
        OR EXISTS (SELECT 1 FROM product_barcodes b WHERE b."productId" = p.id AND b.code = ${f.search}))`);
    }
    if (f.categoryIds?.length) where.push(Prisma.sql`p."categoryId" = ANY(${f.categoryIds}::uuid[])`);
    if (f.supplierId) where.push(Prisma.sql`p."preferredSupplierId" = ${f.supplierId}::uuid`);
    if (f.tracksExpiry !== undefined) where.push(Prisma.sql`p."tracksExpiry" = ${f.tracksExpiry}`);
    if (f.productStatus) where.push(Prisma.sql`p.status = ${Prisma.raw(`'${f.productStatus === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE'}'`)}`);
    if (f.lastMovementFrom) where.push(Prisma.sql`m.last_movement >= ${f.lastMovementFrom}`);
    if (f.lastMovementTo) where.push(Prisma.sql`m.last_movement < ${f.lastMovementTo}`);
    if (f.minValue !== undefined) where.push(Prisma.sql`m.quantity * p."costPrice" >= ${f.minValue}::numeric`);
    if (f.maxValue !== undefined) where.push(Prisma.sql`m.quantity * p."costPrice" <= ${f.maxValue}::numeric`);

    return Prisma.sql`
      WITH pairs AS (
        SELECT sb."productId", sb."stockPointId", sb.quantity, sb.reserved,
               COALESCE(sb."minStock", p."defaultMinStock") AS min_stock,
               COALESCE(sb."maxStock", p."defaultMaxStock") AS max_stock,
               sb."lastMovementAt" AS last_movement,
               COALESCE(i.qty, 0) AS incoming, i.eta AS next_arrival,
               e.next_expiry, COALESCE(c.daily, 0) AS daily
        FROM stock_balances sb
        JOIN products p ON p.id = sb."productId"
        LEFT JOIN (
          SELECT "productId", sp, SUM(qty) AS qty, MIN(eta) AS eta FROM (
            SELECT tl."productId", t."destinationStockPointId" AS sp,
                   COALESCE(tl."shippedQty", tl."approvedQty", tl."requestedQty") AS qty,
                   t."expectedArrivalDate" AS eta
            FROM transfer_lines tl JOIN transfers t ON t.id = tl."transferId"
            WHERE t.status = 'SHIPPED' AND t."destinationStockPointId" = ANY(${ids})
            UNION ALL
            SELECT rl."productId", r."stockPointId" AS sp, COALESCE(rl."expectedQty", rl.quantity) AS qty,
                   r."expectedDate" AS eta
            FROM supplier_receipt_lines rl JOIN supplier_receipts r ON r.id = rl."receiptId"
            WHERE r.status = 'EXPECTED' AND r."stockPointId" = ANY(${ids})
          ) incoming_all
          GROUP BY 1, 2
        ) i ON i."productId" = sb."productId" AND i.sp = sb."stockPointId"
        LEFT JOIN (
          SELECT l."productId", l."stockPointId" AS sp, MIN(l."expiryDate") AS next_expiry
          FROM stock_lots l JOIN products lp ON lp.id = l."productId"
          WHERE l."stockPointId" = ANY(${ids}) AND l.quantity > 0
            AND l."expiryDate" <= CURRENT_DATE + lp."expiryAlertDays"
          GROUP BY 1, 2
        ) e ON e."productId" = sb."productId" AND e.sp = sb."stockPointId"
        LEFT JOIN (
          SELECT mv."productId", mv."stockPointId" AS sp, SUM(mv.quantity) / ${DIVISOR} AS daily
          FROM stock_movements mv
          WHERE mv."stockPointId" = ANY(${ids}) AND mv.direction = 'OUT'
            AND mv.type IN ${CONSUMPTION_TYPES} AND mv."createdAt" >= NOW() - ${WINDOW}
          GROUP BY 1, 2
        ) c ON c."productId" = sb."productId" AND c.sp = sb."stockPointId"
        WHERE sb."organizationId" = ${f.organizationId}::uuid AND sb."stockPointId" = ANY(${ids})
      ),
      grouped AS (${grouped}),
      measured AS (
        SELECT g.*, (g.quantity - g.reserved) AS available,
               CASE WHEN g.daily > 0 THEN GREATEST(g.quantity - g.reserved, 0) / g.daily END AS days_left
        FROM grouped g
      ),
      rows AS (
        SELECT m.*, p.sku, p.name, p."categoryId" AS category_id, c.name AS category_name, u.code AS unit_code,
               p."costPrice" AS cost_price, m.quantity * p."costPrice" AS value, (p.status = 'ACTIVE') AS product_active,
               sp.name AS stock_point_name, bu.name AS business_unit_name,
               CASE WHEN m.quantity <= 0 THEN 'OUT'
                    WHEN m.quantity <= m.min_stock THEN 'LOW'
                    WHEN (m.max_stock IS NOT NULL AND m.quantity > m.max_stock)
                         OR m.days_left > ${Prisma.raw(String(EXCESS_COVERAGE_DAYS))} THEN 'EXCESS'
                    WHEN m.days_left <= ${Prisma.raw(String(WATCH_COVERAGE_DAYS))} THEN 'WATCH'
                    ELSE 'OK' END AS status
        FROM measured m
        JOIN products p ON p.id = m."productId"
        JOIN categories c ON c.id = p."categoryId"
        JOIN units_of_measure u ON u.id = p."unitOfMeasureId"
        LEFT JOIN stock_points sp ON sp.id = m."stockPointId"
        LEFT JOIN business_units bu ON bu.id = sp."businessUnitId"
        WHERE ${Prisma.join(where, ' AND ')}
      )`;
  }

  private tabCondition(tab: StockQueryFilter['tab']): Prisma.Sql {
    switch (tab) {
      case 'LOW':
        return Prisma.sql`status = 'LOW'`;
      case 'OUT':
        return Prisma.sql`status = 'OUT'`;
      case 'EXCESS':
        return Prisma.sql`status = 'EXCESS'`;
      case 'EXPIRING':
        return Prisma.sql`next_expiry IS NOT NULL`;
      default:
        return Prisma.sql`TRUE`;
    }
  }

  private orderBy(f: StockQueryFilter): Prisma.Sql {
    const tie = Prisma.raw(`name ASC, "productId" ASC, "stockPointId" ASC NULLS FIRST`);
    if (f.sort) {
      const dir = f.order === 'desc' ? 'DESC' : 'ASC';
      return Prisma.sql`${Prisma.raw(`${SORT_SQL[f.sort]} ${dir} NULLS LAST`)}, ${tie}`;
    }
    // UC-S07: "menos dias de stock primeiro"; UC-S06: menor stock relativo ao mínimo primeiro.
    return f.grain === 'point'
      ? Prisma.sql`${STATUS_RANK} ASC, days_left ASC NULLS LAST, ${tie}`
      : Prisma.sql`quantity / NULLIF(min_stock, 0) ASC NULLS LAST, quantity ASC, ${tie}`;
  }

  async list(f: StockQueryFilter): Promise<{ items: StockRow[]; total: number }> {
    if (!f.stockPointIds.length) return { items: [], total: 0 };
    const base = this.base(f);
    const tab = this.tabCondition(f.tab);
    const [rows, count] = await Promise.all([
      this.prisma.$queryRaw<RawStockRow[]>`${base}
        SELECT "productId" AS product_id, sku, name, category_id, category_name, unit_code,
               "stockPointId" AS stock_point_id, stock_point_name, business_unit_name, point_count::int AS point_count,
               quantity::float8 AS quantity, reserved::float8 AS reserved, available::float8 AS available,
               incoming::float8 AS incoming, next_arrival, min_stock::float8 AS min_stock, max_stock::float8 AS max_stock,
               cost_price::float8 AS cost_price, value::float8 AS value, daily::float8 AS daily,
               days_left::float8 AS days_left, next_expiry, last_movement, status, product_active
        FROM rows WHERE ${tab}
        ORDER BY ${this.orderBy(f)}
        LIMIT ${f.pageSize} OFFSET ${(f.page - 1) * f.pageSize}`,
      this.prisma.$queryRaw<{ total: number }[]>`${base} SELECT COUNT(*)::int AS total FROM rows WHERE ${tab}`,
    ]);
    return { total: count[0]?.total ?? 0, items: rows.map(toStockRow) };
  }

  async counts(f: BaseFilter): Promise<StockCounts> {
    const empty: StockCounts = { all: 0, ok: 0, watch: 0, low: 0, out: 0, excess: 0, expiring: 0, totalValue: 0 };
    if (!f.stockPointIds.length) return empty;
    const [r] = await this.prisma.$queryRaw<StockCounts[]>`${this.base(f)}
      SELECT COUNT(*)::int AS "all",
             COUNT(*) FILTER (WHERE status = 'OK')::int AS ok,
             COUNT(*) FILTER (WHERE status = 'WATCH')::int AS watch,
             COUNT(*) FILTER (WHERE status = 'LOW')::int AS low,
             COUNT(*) FILTER (WHERE status = 'OUT')::int AS "out",
             COUNT(*) FILTER (WHERE status = 'EXCESS')::int AS excess,
             COUNT(*) FILTER (WHERE next_expiry IS NOT NULL)::int AS expiring,
             COALESCE(SUM(value), 0)::float8 AS "totalValue"
      FROM rows`;
    return r ?? empty;
  }

  async expiringLotsCount(stockPointIds: string[], days: number): Promise<number> {
    if (!stockPointIds.length) return 0;
    const [r] = await this.prisma.$queryRaw<{ total: number }[]>`
      SELECT COUNT(*)::int AS total FROM stock_lots
      WHERE "stockPointId" = ANY(${stockPointIds}::uuid[]) AND quantity > 0
        AND "expiryDate" <= CURRENT_DATE + ${days}::int`;
    return r?.total ?? 0;
  }

  async pendingTransfers(organizationId: string, ids: string[]): Promise<PendingTransferCounts> {
    if (!ids.length) return { toApprove: 0, toShip: 0, inTransit: 0, toReceive: 0 };
    const t = this.prisma.transfer;
    const [toApprove, toShip, inTransit, toReceive] = await Promise.all([
      t.count({
        where: {
          organizationId,
          status: { in: ['SUBMITTED', 'AWAITING_DESTINATION'] },
          OR: [{ originStockPointId: { in: ids } }, { destinationStockPointId: { in: ids } }],
        },
      }),
      t.count({ where: { organizationId, status: 'APPROVED', originStockPointId: { in: ids } } }),
      t.count({ where: { organizationId, status: 'SHIPPED', originStockPointId: { in: ids } } }),
      t.count({ where: { organizationId, status: 'SHIPPED', destinationStockPointId: { in: ids } } }),
    ]);
    return { toApprove, toShip, inTransit, toReceive };
  }

  async valueByPoint(ids: string[]): Promise<PointValueRow[]> {
    if (!ids.length) return [];
    return this.prisma.$queryRaw<PointValueRow[]>`
      SELECT sp.id AS "stockPointId", sp.name AS "stockPointName", bu.name AS "businessUnitName",
             COALESCE(SUM(sb.quantity * p."costPrice"), 0)::float8 AS value
      FROM stock_points sp
      JOIN business_units bu ON bu.id = sp."businessUnitId"
      LEFT JOIN stock_balances sb ON sb."stockPointId" = sp.id
      LEFT JOIN products p ON p.id = sb."productId"
      WHERE sp.id = ANY(${ids}::uuid[])
      GROUP BY sp.id, sp.name, bu.name
      ORDER BY value DESC, sp.name`;
  }

  async productByPoint(organizationId: string, productId: string, ids: string[]): Promise<ProductPointStockRow[]> {
    if (!ids.length) return [];
    const rows = await this.prisma.$queryRaw<
      {
        stock_point_id: string;
        stock_point_name: string;
        business_unit_id: string;
        business_unit_name: string;
        quantity: number;
        reserved: number;
        min_override: number | null;
        max_override: number | null;
        default_min: number;
        default_max: number | null;
        incoming: number;
        daily: number;
      }[]
    >`
      SELECT sp.id AS stock_point_id, sp.name AS stock_point_name, bu.id AS business_unit_id, bu.name AS business_unit_name,
             COALESCE(sb.quantity, 0)::float8 AS quantity, COALESCE(sb.reserved, 0)::float8 AS reserved,
             sb."minStock"::float8 AS min_override, sb."maxStock"::float8 AS max_override,
             p."defaultMinStock"::float8 AS default_min, p."defaultMaxStock"::float8 AS default_max,
             COALESCE((
               SELECT SUM(COALESCE(tl."shippedQty", tl."approvedQty", tl."requestedQty"))
               FROM transfer_lines tl JOIN transfers t ON t.id = tl."transferId"
               WHERE t.status = 'SHIPPED' AND t."destinationStockPointId" = sp.id AND tl."productId" = p.id
             ), 0)::float8 + COALESCE((
               SELECT SUM(COALESCE(rl."expectedQty", rl.quantity))
               FROM supplier_receipt_lines rl JOIN supplier_receipts r ON r.id = rl."receiptId"
               WHERE r.status = 'EXPECTED' AND r."stockPointId" = sp.id AND rl."productId" = p.id
             ), 0)::float8 AS incoming,
             COALESCE((
               SELECT SUM(mv.quantity) / ${DIVISOR} FROM stock_movements mv
               WHERE mv."stockPointId" = sp.id AND mv."productId" = p.id AND mv.direction = 'OUT'
                 AND mv.type IN ${CONSUMPTION_TYPES} AND mv."createdAt" >= NOW() - ${WINDOW}
             ), 0)::float8 AS daily
      FROM products p
      CROSS JOIN stock_points sp
      JOIN business_units bu ON bu.id = sp."businessUnitId"
      LEFT JOIN stock_balances sb ON sb."stockPointId" = sp.id AND sb."productId" = p.id
      WHERE p.id = ${productId}::uuid AND p."organizationId" = ${organizationId}::uuid
        AND sp."organizationId" = ${organizationId}::uuid AND sp.id = ANY(${ids}::uuid[])
      ORDER BY bu.name, sp.name`;
    return rows.map((r) => {
      const minStock = r.min_override ?? r.default_min;
      const maxStock = r.max_override ?? r.default_max;
      const available = r.quantity - r.reserved;
      const daysLeft = r.daily > 0 ? Math.max(available, 0) / r.daily : null;
      return {
        stockPointId: r.stock_point_id,
        stockPointName: r.stock_point_name,
        businessUnitId: r.business_unit_id,
        businessUnitName: r.business_unit_name,
        quantity: r.quantity,
        reserved: r.reserved,
        available,
        incoming: r.incoming,
        minStock,
        maxStock,
        minStockOverride: r.min_override,
        maxStockOverride: r.max_override,
        daysLeft,
        status: stockStatus({ quantity: r.quantity, minStock, maxStock, daysLeft }),
      };
    });
  }

  async lots(productId: string, ids: string[]): Promise<LotRow[]> {
    const rows = await this.prisma.stockLot.findMany({
      where: { productId, stockPointId: { in: ids }, quantity: { gt: 0 } },
      orderBy: { expiryDate: 'asc' },
    });
    return rows.map((l) => ({
      stockPointId: l.stockPointId,
      lotNumber: l.lotNumber,
      expiryDate: l.expiryDate,
      quantity: Number(l.quantity),
    }));
  }

  async lastMovements(productId: string, ids: string[], limit: number): Promise<MovementRow[]> {
    const rows = await this.prisma.stockMovement.findMany({
      where: { productId, stockPointId: { in: ids } },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    return rows.map((m) => ({
      id: m.id,
      createdAt: m.createdAt,
      stockPointId: m.stockPointId,
      type: m.type,
      direction: m.direction,
      quantity: Number(m.quantity),
      balanceAfter: Number(m.balanceAfter),
      documentType: m.documentType,
      documentId: m.documentId,
      documentNumber: m.documentNumber,
    }));
  }

  async movements(f: MovementFilter): Promise<{ items: MovementLedgerRow[]; total: number }> {
    if (!f.stockPointIds.length) return { items: [], total: 0 };
    const where: Prisma.StockMovementWhereInput = {
      organizationId: f.organizationId,
      stockPointId: { in: f.stockPointIds },
      createdAt: { gte: f.from, lt: f.to },
    };
    if (f.productId) where.productId = f.productId;
    if (f.types?.length) where.type = { in: f.types as Prisma.EnumMovementTypeFilter['in'] };
    if (f.direction) where.direction = f.direction;
    if (f.document) where.documentNumber = { contains: f.document.trim(), mode: 'insensitive' };
    if (f.userId) where.userId = f.userId;
    if (f.categoryIds?.length) {
      const ids = await this.prisma.product.findMany({
        where: { organizationId: f.organizationId, categoryId: { in: f.categoryIds } },
        select: { id: true },
      });
      where.productId = f.productId && ids.some((p) => p.id === f.productId) ? f.productId : { in: ids.map((p) => p.id) };
    }
    const [rows, total] = await Promise.all([
      this.prisma.stockMovement.findMany({
        where,
        orderBy: [{ createdAt: f.order }, { id: f.order }],
        skip: (f.page - 1) * f.pageSize,
        take: f.pageSize,
      }),
      this.prisma.stockMovement.count({ where }),
    ]);
    const productIds = [...new Set(rows.map((r) => r.productId))];
    const pointIds = [...new Set(rows.map((r) => r.stockPointId))];
    const userIds = [...new Set(rows.map((r) => r.userId))];
    const [products, points, users, lots] = await Promise.all([
      this.prisma.product.findMany({
        where: { id: { in: productIds } },
        select: { id: true, sku: true, name: true, unitOfMeasure: { select: { code: true } } },
      }),
      this.prisma.stockPoint.findMany({
        where: { id: { in: pointIds } },
        select: { id: true, name: true, businessUnit: { select: { name: true } } },
      }),
      this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }),
      this.prisma.stockLot.findMany({
        where: { stockPointId: { in: pointIds }, productId: { in: productIds }, lotNumber: { in: rows.map((r) => r.lotNumber).filter((x): x is string => !!x) } },
        select: { stockPointId: true, productId: true, lotNumber: true, expiryDate: true },
      }),
    ]);
    const pm = new Map(products.map((p) => [p.id, p]));
    const sm = new Map(points.map((p) => [p.id, p]));
    const um = new Map(users.map((u) => [u.id, u.name]));
    const lm = new Map(lots.map((l) => [`${l.stockPointId}|${l.productId}|${l.lotNumber}`, l.expiryDate]));
    return {
      total,
      items: rows.map((m) => {
        const p = pm.get(m.productId);
        const sp = sm.get(m.stockPointId);
        const quantity = Number(m.quantity);
        const unitCost = Number(m.unitCost);
        return {
          id: m.id,
          createdAt: m.createdAt,
          stockPointId: m.stockPointId,
          stockPointName: sp?.name ?? '',
          businessUnitName: sp?.businessUnit.name ?? '',
          productId: m.productId,
          sku: p?.sku ?? '',
          productName: p?.name ?? '',
          unitCode: p?.unitOfMeasure.code ?? '',
          lotNumber: m.lotNumber,
          expiryDate: m.lotNumber ? (lm.get(`${m.stockPointId}|${m.productId}|${m.lotNumber}`) ?? null) : null,
          type: m.type,
          direction: m.direction,
          quantity,
          balanceAfter: Number(m.balanceAfter),
          unitCost,
          value: Math.round(quantity * unitCost * 100) / 100,
          documentType: m.documentType,
          documentId: m.documentId,
          documentNumber: m.documentNumber,
          userId: m.userId,
          userName: um.get(m.userId) ?? null,
          notes: m.notes,
        };
      }),
    };
  }

  async kardex(stockPointId: string, productId: string, from: Date, to: Date): Promise<KardexSummary> {
    const [before, inPeriod, lastInPeriod, balance] = await Promise.all([
      this.prisma.stockMovement.findFirst({
        where: { stockPointId, productId, createdAt: { lt: from } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { balanceAfter: true },
      }),
      this.prisma.stockMovement.groupBy({
        by: ['direction'],
        where: { stockPointId, productId, createdAt: { gte: from, lt: to } },
        _sum: { quantity: true },
      }),
      this.prisma.stockMovement.findFirst({
        where: { stockPointId, productId, createdAt: { lt: to } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { balanceAfter: true },
      }),
      this.prisma.stockBalance.findUnique({ where: { stockPointId_productId: { stockPointId, productId } }, select: { quantity: true } }),
    ]);
    const sum = (d: 'IN' | 'OUT') => Number(inPeriod.find((g) => g.direction === d)?._sum.quantity ?? 0);
    return {
      openingBalance: Number(before?.balanceAfter ?? 0),
      totalIn: sum('IN'),
      totalOut: sum('OUT'),
      closingBalance: Number(lastInPeriod?.balanceAfter ?? 0),
      currentBalance: Number(balance?.quantity ?? 0),
    };
  }

  async existingProductIds(organizationId: string, productIds: string[]): Promise<string[]> {
    const rows = await this.prisma.product.findMany({
      where: { organizationId, id: { in: productIds } },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  async upsertParameters(organizationId: string, items: StockParameterInput[]): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      for (const i of items) {
        await tx.stockBalance.upsert({
          where: { stockPointId_productId: { stockPointId: i.stockPointId, productId: i.productId } },
          create: { organizationId, stockPointId: i.stockPointId, productId: i.productId, minStock: i.minStock, maxStock: i.maxStock },
          update: { minStock: i.minStock, maxStock: i.maxStock },
        });
      }
      // UC-S11 — um novo mínimo pode abrir ou fechar alertas de reposição.
      await ReplenishmentAlerts.sync(tx, organizationId, items);
    });
  }
}

function toStockRow(r: RawStockRow): StockRow {
  return {
    productId: r.product_id,
    sku: r.sku,
    name: r.name,
    categoryId: r.category_id,
    categoryName: r.category_name,
    unitCode: r.unit_code,
    stockPointId: r.stock_point_id,
    stockPointName: r.stock_point_name,
    businessUnitName: r.business_unit_name,
    pointCount: r.point_count,
    quantity: r.quantity,
    reserved: r.reserved,
    available: r.available,
    incoming: r.incoming,
    nextArrival: r.next_arrival,
    minStock: r.min_stock,
    maxStock: r.max_stock,
    costPrice: r.cost_price,
    value: r.value,
    dailyConsumption: r.daily,
    daysLeft: r.days_left === null ? null : Math.round(r.days_left * 10) / 10,
    nextExpiry: r.next_expiry,
    lastMovementAt: r.last_movement,
    status: r.status,
    productActive: r.product_active,
  };
}
