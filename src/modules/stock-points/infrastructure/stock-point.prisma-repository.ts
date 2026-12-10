import { Injectable } from '@nestjs/common';
import { Prisma, StockPoint as SpRecord } from '@prisma/client';
import { RecordStatus } from '@/shared/domain/auth-context';
import { DuplicateValueError } from '@/shared/domain/errors/domain.error';
import { PrismaService } from '@/shared/infrastructure/database/prisma.service';
import { uniqueViolationFields } from '@/shared/infrastructure/database/prisma-errors';
import { StockPoint } from '../domain/stock-point.entity';
import { IStockPointRepository, StockPointListRow } from '../domain/stock-point-repository.interface';

const PENDING = ['SUBMITTED', 'APPROVED', 'AWAITING_DESTINATION', 'SHIPPED', 'RECEIVED_WITH_DISCREPANCIES'] as const;

@Injectable()
export class StockPointPrismaRepository implements IStockPointRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(organizationId: string, id: string): Promise<StockPoint | null> {
    const row = await this.prisma.stockPoint.findFirst({ where: { id, organizationId } });
    return row ? toDomain(row) : null;
  }

  async list(filter: {
    organizationId: string;
    ids: string[] | null;
    businessUnitId?: string;
    search?: string;
    status?: RecordStatus;
    page: number;
    pageSize: number;
  }): Promise<{ items: StockPointListRow[]; total: number }> {
    const where: Prisma.StockPointWhereInput = {
      organizationId: filter.organizationId,
      ...(filter.ids ? { id: { in: filter.ids } } : {}),
      ...(filter.businessUnitId ? { businessUnitId: filter.businessUnitId } : {}),
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.search
        ? { OR: [{ name: { contains: filter.search, mode: 'insensitive' } }, { code: { contains: filter.search, mode: 'insensitive' } }] }
        : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.stockPoint.findMany({
        where,
        orderBy: [{ businessUnit: { name: 'asc' } }, { name: 'asc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
        include: { businessUnit: { select: { name: true } } },
      }),
      this.prisma.stockPoint.count({ where }),
    ]);
    const ids = rows.map((r) => r.id);
    const responsibleIds = rows.map((r) => r.responsibleUserId).filter((x): x is string => !!x);
    const [stats, responsibles] = await Promise.all([
      this.stats(ids),
      responsibleIds.length
        ? this.prisma.user.findMany({ where: { id: { in: responsibleIds } }, select: { id: true, name: true } })
        : Promise.resolve([]),
    ]);
    const names = new Map(responsibles.map((u) => [u.id, u.name]));
    return {
      total,
      items: rows.map((r) => {
        const s = stats.get(r.id);
        return {
          id: r.id,
          code: r.code,
          name: r.name,
          type: r.type,
          businessUnitId: r.businessUnitId,
          businessUnitName: r.businessUnit.name,
          province: r.province,
          municipality: r.municipality,
          responsibleName: r.responsibleUserId ? (names.get(r.responsibleUserId) ?? null) : null,
          status: r.status,
          productCount: s?.productCount ?? 0,
          stockValue: s?.stockValue ?? 0,
          lowStockCount: s?.lowStockCount ?? 0,
        };
      }),
    };
  }

  private async stats(ids: string[]): Promise<Map<string, { productCount: number; stockValue: number; lowStockCount: number }>> {
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<
      { stock_point_id: string; product_count: bigint; stock_value: Prisma.Decimal | null; low_count: bigint }[]
    >`
      SELECT sb."stockPointId" AS stock_point_id,
             COUNT(*) FILTER (WHERE sb.quantity > 0) AS product_count,
             SUM(sb.quantity * p."costPrice") AS stock_value,
             COUNT(*) FILTER (WHERE sb.quantity <= COALESCE(sb."minStock", p."defaultMinStock")) AS low_count
      FROM stock_balances sb
      JOIN products p ON p.id = sb."productId" AND p.status = 'ACTIVE'
      WHERE sb."stockPointId" IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
      GROUP BY sb."stockPointId"`;
    return new Map(
      rows.map((r) => [
        r.stock_point_id,
        { productCount: Number(r.product_count), stockValue: Number(r.stock_value ?? 0), lowStockCount: Number(r.low_count) },
      ]),
    );
  }

  async save(point: StockPoint): Promise<void> {
    const { id, createdAt: _c, updatedAt: _u, ...data } = point.snapshot();
    try {
      await this.prisma.stockPoint.upsert({ where: { id }, create: { id, ...data }, update: data });
    } catch (error: unknown) {
      if (uniqueViolationFields(error)) throw new DuplicateValueError('StockPoint', 'code', point.code);
      throw error;
    }
  }

  async hasStock(id: string): Promise<boolean> {
    return (await this.prisma.stockBalance.count({ where: { stockPointId: id, quantity: { gt: 0 } } })) > 0;
  }

  async hasMovements(id: string): Promise<boolean> {
    return (await this.prisma.stockMovement.count({ where: { stockPointId: id }, take: 1 })) > 0;
  }

  countPendingTransfers(id: string): Promise<number> {
    return this.prisma.transfer.count({
      where: { status: { in: [...PENDING] }, OR: [{ originStockPointId: id }, { destinationStockPointId: id }] },
    });
  }
}

function toDomain(r: SpRecord): StockPoint {
  return StockPoint.restore({
    id: r.id,
    organizationId: r.organizationId,
    businessUnitId: r.businessUnitId,
    code: r.code,
    name: r.name,
    type: r.type,
    address: r.address,
    province: r.province,
    municipality: r.municipality,
    latitude: r.latitude ? Number(r.latitude) : null,
    longitude: r.longitude ? Number(r.longitude) : null,
    responsibleUserId: r.responsibleUserId,
    phone: r.phone,
    email: r.email,
    sellable: r.sellable,
    canSendTransfers: r.canSendTransfers,
    canReceiveTransfers: r.canReceiveTransfers,
    canReceiveFromSuppliers: r.canReceiveFromSuppliers,
    status: r.status,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  });
}
