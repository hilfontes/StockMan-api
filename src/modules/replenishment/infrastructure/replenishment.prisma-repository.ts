import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CONSUMPTION_WINDOW_DAYS } from '@/modules/stock/domain/stock-status';
import { PrismaService } from '@/shared/infrastructure/database/prisma.service';
import { ReplenishmentAlerts } from '@/shared/infrastructure/stock/replenishment-alerts';
import { AlertFilter, AlertKpis, AlertRow, IReplenishmentRepository } from '../domain/replenishment-repository.interface';
import { AlertDocumentType, AlertLevel, OpenAlertStatus, OriginCandidate } from '../domain/replenishment-rules';

/** Mesmo cálculo de consumo do módulo de stock (UC-S06/UC-S07): saídas por remessa e ajuste, 30 dias. */
const CONSUMPTION_TYPES = Prisma.raw(`('TRANSFER_SHIPMENT','ADJUSTMENT','SALE')`);
const WINDOW = Prisma.raw(`INTERVAL '${CONSUMPTION_WINDOW_DAYS} days'`);
const DIVISOR = Prisma.raw(`${CONSUMPTION_WINDOW_DAYS}.0`);

interface RawAlert {
  id: string;
  status: OpenAlertStatus;
  level: AlertLevel;
  opened_at: Date;
  document_type: AlertDocumentType | null;
  document_id: string | null;
  document_number: string | null;
  stock_point_id: string;
  stock_point_code: string;
  stock_point_name: string;
  business_unit_id: string;
  business_unit_code: string;
  business_unit_name: string;
  product_id: string;
  sku: string;
  product_name: string;
  unit_code: string;
  category_id: string;
  category_name: string;
  cost_price: number;
  supplier_id: string | null;
  supplier_name: string | null;
  quantity: number;
  reserved: number;
  min_stock: number;
  max_stock: number | null;
  incoming: number;
  daily: number;
  days_left: number | null;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Leitura dos alertas de reposição (UC-S11) com stock, trânsito e consumo num único plano SQL. */
@Injectable()
export class ReplenishmentPrismaRepository implements IReplenishmentRepository {
  constructor(private readonly prisma: PrismaService) {}

  async sync(organizationId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await ReplenishmentAlerts.sync(tx, organizationId);
      await ReplenishmentAlerts.syncProgress(tx, organizationId);
    });
  }

  private base(f: AlertFilter): Prisma.Sql {
    const ids = Prisma.sql`${f.scopeIds}::uuid[]`;
    const where: Prisma.Sql[] = [
      Prisma.sql`a."organizationId" = ${f.organizationId}::uuid`,
      Prisma.sql`a.status <> 'CLOSED'`,
      Prisma.sql`a."stockPointId" = ANY(${ids})`,
    ];
    if (f.status) where.push(Prisma.sql`a.status = ${f.status}::"AlertStatus"`);
    if (f.level) where.push(Prisma.sql`a.level = ${f.level}`);
    if (f.categoryId) where.push(Prisma.sql`p."categoryId" = ${f.categoryId}::uuid`);
    if (f.search) {
      const like = `%${escapeLike(f.search)}%`;
      where.push(Prisma.sql`(p.name ILIKE ${like} OR p.sku ILIKE ${like} OR sp.name ILIKE ${like}
        OR EXISTS (SELECT 1 FROM product_barcodes b WHERE b."productId" = p.id AND b.code = ${f.search}))`);
    }

    return Prisma.sql`
      WITH alerts AS (
        SELECT a.id, a.status, a.level, a."openedAt" AS opened_at, a."documentType" AS document_type,
               a."documentId" AS document_id, a."documentNumber" AS document_number,
               a."stockPointId", a."productId",
               sp.code AS stock_point_code, sp.name AS stock_point_name,
               bu.id AS business_unit_id, bu.code AS business_unit_code, bu.name AS business_unit_name,
               p.sku, p.name AS product_name, u.code AS unit_code, c.id AS category_id, c.name AS category_name,
               p."costPrice" AS cost_price, s.id AS supplier_id, s.name AS supplier_name,
               COALESCE(sb.quantity, 0) AS quantity, COALESCE(sb.reserved, 0) AS reserved,
               COALESCE(sb."minStock", p."defaultMinStock") AS min_stock,
               COALESCE(sb."maxStock", p."defaultMaxStock") AS max_stock
        FROM replenishment_alerts a
        JOIN stock_points sp ON sp.id = a."stockPointId"
        JOIN business_units bu ON bu.id = sp."businessUnitId"
        JOIN products p ON p.id = a."productId"
        JOIN categories c ON c.id = p."categoryId"
        JOIN units_of_measure u ON u.id = p."unitOfMeasureId"
        LEFT JOIN suppliers s ON s.id = p."preferredSupplierId" AND s.status = 'ACTIVE'
        LEFT JOIN stock_balances sb ON sb."stockPointId" = a."stockPointId" AND sb."productId" = a."productId"
        WHERE ${Prisma.join(where, ' AND ')}
      ),
      incoming AS (
        SELECT "productId", sp, SUM(qty) AS qty FROM (
          SELECT tl."productId", t."destinationStockPointId" AS sp,
                 COALESCE(tl."shippedQty", tl."approvedQty", tl."requestedQty") AS qty
          FROM transfer_lines tl JOIN transfers t ON t.id = tl."transferId"
          WHERE t.status = 'SHIPPED' AND t."destinationStockPointId" = ANY(${ids})
          UNION ALL
          SELECT rl."productId", r."stockPointId" AS sp, COALESCE(rl."expectedQty", rl.quantity) AS qty
          FROM supplier_receipt_lines rl JOIN supplier_receipts r ON r.id = rl."receiptId"
          WHERE r.status = 'EXPECTED' AND r."stockPointId" = ANY(${ids})
        ) x GROUP BY 1, 2
      ),
      consumption AS (
        SELECT mv."productId", mv."stockPointId" AS sp, SUM(mv.quantity) / ${DIVISOR} AS daily
        FROM stock_movements mv
        WHERE mv."stockPointId" = ANY(${ids}) AND mv.direction = 'OUT'
          AND mv.type IN ${CONSUMPTION_TYPES} AND mv."createdAt" >= NOW() - ${WINDOW}
        GROUP BY 1, 2
      ),
      rows AS (
        SELECT al.*, COALESCE(i.qty, 0) AS incoming, COALESCE(cn.daily, 0) AS daily,
               CASE WHEN cn.daily > 0 THEN GREATEST(al.quantity - al.reserved, 0) / cn.daily END AS days_left
        FROM alerts al
        LEFT JOIN incoming i ON i."productId" = al."productId" AND i.sp = al."stockPointId"
        LEFT JOIN consumption cn ON cn."productId" = al."productId" AND cn.sp = al."stockPointId"
      )`;
  }

  async list(f: AlertFilter): Promise<{ items: AlertRow[]; total: number }> {
    if (!f.scopeIds.length) return { items: [], total: 0 };
    const base = this.base(f);
    const [rows, count] = await Promise.all([
      this.prisma.$queryRaw<RawAlert[]>`${base}
        SELECT id, status, level, opened_at, document_type, document_id, document_number,
               "stockPointId" AS stock_point_id, stock_point_code, stock_point_name,
               business_unit_id, business_unit_code, business_unit_name,
               "productId" AS product_id, sku, product_name, unit_code, category_id, category_name,
               cost_price::float8 AS cost_price, supplier_id, supplier_name,
               quantity::float8 AS quantity, reserved::float8 AS reserved,
               min_stock::float8 AS min_stock, max_stock::float8 AS max_stock,
               incoming::float8 AS incoming, daily::float8 AS daily, days_left::float8 AS days_left
        FROM rows
        ORDER BY CASE level WHEN 'OUT' THEN 0 ELSE 1 END, days_left ASC NULLS LAST, product_name ASC, stock_point_name ASC, id ASC
        LIMIT ${f.pageSize} OFFSET ${(f.page - 1) * f.pageSize}`,
      this.prisma.$queryRaw<{ total: number }[]>`${base} SELECT COUNT(*)::int AS total FROM rows`,
    ]);

    const productIds = [...new Set(rows.map((r) => r.product_id))];
    const packagings = productIds.length
      ? await this.prisma.productPackaging.findMany({ where: { productId: { in: productIds } }, select: { productId: true, factor: true } })
      : [];
    const factors = new Map<string, number[]>();
    for (const p of packagings) factors.set(p.productId, [...(factors.get(p.productId) ?? []), Number(p.factor)]);

    return {
      total: count[0]?.total ?? 0,
      items: rows.map(
        (r): AlertRow => ({
          id: r.id,
          status: r.status,
          level: r.level,
          openedAt: r.opened_at,
          document: r.document_type && r.document_id ? { type: r.document_type, id: r.document_id, number: r.document_number } : null,
          stockPoint: {
            id: r.stock_point_id,
            code: r.stock_point_code,
            name: r.stock_point_name,
            businessUnitId: r.business_unit_id,
            businessUnitCode: r.business_unit_code,
            businessUnitName: r.business_unit_name,
          },
          product: {
            id: r.product_id,
            sku: r.sku,
            name: r.product_name,
            unitCode: r.unit_code,
            categoryId: r.category_id,
            categoryName: r.category_name,
            costPrice: r.cost_price,
            preferredSupplier: r.supplier_id && r.supplier_name ? { id: r.supplier_id, name: r.supplier_name } : null,
            packagingFactors: factors.get(r.product_id) ?? [],
          },
          quantity: r.quantity,
          reserved: r.reserved,
          available: Math.round((r.quantity - r.reserved) * 1000) / 1000,
          minStock: r.min_stock,
          maxStock: r.max_stock,
          incoming: r.incoming,
          dailyConsumption: r.daily,
          daysLeft: r.days_left,
        }),
      ),
    };
  }

  async kpis(organizationId: string, scopeIds: string[]): Promise<AlertKpis> {
    if (!scopeIds.length) return { open: 0, out: 0, low: 0, inProgress: 0 };
    const [r] = await this.prisma.$queryRaw<AlertKpis[]>`
      SELECT COUNT(*)::int AS "open",
             COUNT(*) FILTER (WHERE level = 'OUT')::int AS "out",
             COUNT(*) FILTER (WHERE level = 'LOW')::int AS "low",
             COUNT(*) FILTER (WHERE status = 'IN_PROGRESS')::int AS "inProgress"
      FROM replenishment_alerts
      WHERE "organizationId" = ${organizationId}::uuid AND status <> 'CLOSED' AND "stockPointId" = ANY(${scopeIds}::uuid[])`;
    return r ?? { open: 0, out: 0, low: 0, inProgress: 0 };
  }

  async originCandidates(organizationId: string, productIds: string[]): Promise<Map<string, OriginCandidate[]>> {
    const map = new Map<string, OriginCandidate[]>();
    if (!productIds.length) return map;
    // Só pontos da mesma Organização (regra 7.12), ativos, de UN ativas e que podem enviar remessas.
    const rows = await this.prisma.$queryRaw<
      { product_id: string; stock_point_id: string; name: string; business_unit_id: string; business_unit_name: string; available: number; min_stock: number; stock_visible: boolean; stock_visible_operators: boolean }[]
    >`
      SELECT sb."productId" AS product_id, sb."stockPointId" AS stock_point_id, sp.name,
             bu.id AS business_unit_id, bu.name AS business_unit_name, bu."requisitionStockVisible" AS stock_visible,
             bu."requisitionStockVisibleToOperators" AS stock_visible_operators,
             (sb.quantity - sb.reserved)::float8 AS available,
             COALESCE(sb."minStock", p."defaultMinStock")::float8 AS min_stock
      FROM stock_balances sb
      JOIN stock_points sp ON sp.id = sb."stockPointId"
      JOIN business_units bu ON bu.id = sp."businessUnitId"
      JOIN products p ON p.id = sb."productId"
      WHERE sb."organizationId" = ${organizationId}::uuid AND sp."organizationId" = ${organizationId}::uuid
        AND sb."productId" = ANY(${productIds}::uuid[])
        AND sp.status = 'ACTIVE' AND bu.status = 'ACTIVE' AND sp."canSendTransfers" = TRUE
        AND sb.quantity - sb.reserved > 0`;
    for (const r of rows) {
      const list = map.get(r.product_id) ?? [];
      list.push({
        stockPointId: r.stock_point_id,
        name: r.name,
        businessUnitId: r.business_unit_id,
        businessUnitName: r.business_unit_name,
        active: true,
        canSendTransfers: true,
        available: r.available,
        minStock: r.min_stock,
        requisitionStockVisible: r.stock_visible,
        requisitionStockVisibleToOperators: r.stock_visible_operators,
      });
      map.set(r.product_id, list);
    }
    return map;
  }
}
