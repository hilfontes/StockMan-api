import { Injectable } from '@nestjs/common';
import { BusinessUnit as BuRecord, Prisma } from '@prisma/client';
import { RecordStatus } from '@/shared/domain/auth-context';
import { PrismaService } from '@/shared/infrastructure/database/prisma.service';
import { uniqueViolationFields } from '@/shared/infrastructure/database/prisma-errors';
import { BusinessUnit } from '../domain/business-unit.entity';
import { BusinessUnitDuplicateError } from '../domain/business-unit.errors';
import { BusinessUnitListRow, IBusinessUnitRepository } from '../domain/business-unit-repository.interface';

const PENDING_TRANSFER_STATUSES = ['SUBMITTED', 'APPROVED', 'AWAITING_DESTINATION', 'SHIPPED', 'RECEIVED_WITH_DISCREPANCIES'] as const;

@Injectable()
export class BusinessUnitPrismaRepository implements IBusinessUnitRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(organizationId: string, id: string): Promise<BusinessUnit | null> {
    const row = await this.prisma.businessUnit.findFirst({ where: { id, organizationId } });
    return row ? toDomain(row) : null;
  }

  async list(filter: {
    organizationId: string;
    onlyIds?: string[];
    search?: string;
    status?: RecordStatus;
    page: number;
    pageSize: number;
  }): Promise<{ items: BusinessUnitListRow[]; total: number }> {
    const where: Prisma.BusinessUnitWhereInput = {
      organizationId: filter.organizationId,
      ...(filter.onlyIds ? { id: { in: filter.onlyIds } } : {}),
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.search
        ? { OR: [{ name: { contains: filter.search, mode: 'insensitive' } }, { code: { contains: filter.search, mode: 'insensitive' } }] }
        : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.businessUnit.findMany({
        where,
        orderBy: { name: 'asc' },
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
        include: { _count: { select: { stockPoints: true, users: true } } },
      }),
      this.prisma.businessUnit.count({ where }),
    ]);
    const values = await this.stockValues(rows.map((r) => r.id));
    return {
      total,
      items: rows.map((r) => ({
        id: r.id,
        code: r.code,
        name: r.name,
        province: r.province,
        status: r.status,
        stockPointCount: r._count.stockPoints,
        userCount: r._count.users,
        stockValue: values.get(r.id) ?? 0,
      })),
    };
  }

  private async stockValues(ids: string[]): Promise<Map<string, number>> {
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<{ business_unit_id: string; value: Prisma.Decimal | null }[]>`
      SELECT sp."businessUnitId" AS business_unit_id, SUM(sb.quantity * p."costPrice") AS value
      FROM stock_balances sb
      JOIN stock_points sp ON sp.id = sb."stockPointId"
      JOIN products p ON p.id = sb."productId"
      WHERE sp."businessUnitId" IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
      GROUP BY sp."businessUnitId"`;
    return new Map(rows.map((r) => [r.business_unit_id, Number(r.value ?? 0)]));
  }

  async save(unit: BusinessUnit): Promise<void> {
    const { id, createdAt: _c, updatedAt: _u, ...data } = unit.snapshot();
    try {
      await this.prisma.businessUnit.upsert({ where: { id }, create: { id, ...data }, update: data });
    } catch (error: unknown) {
      const fields = uniqueViolationFields(error);
      if (fields?.includes('code')) throw new BusinessUnitDuplicateError('code', unit.code);
      if (fields) throw new BusinessUnitDuplicateError('name', unit.name);
      throw error;
    }
  }

  async hasIssuedDocuments(id: string): Promise<boolean> {
    return (await this.prisma.documentSequence.count({ where: { businessUnitId: id, lastValue: { gt: 0 } } })) > 0;
  }

  countPendingTransfers(id: string): Promise<number> {
    return this.prisma.transfer.count({
      where: {
        status: { in: [...PENDING_TRANSFER_STATUSES] },
        OR: [{ originBusinessUnitId: id }, { destinationBusinessUnitId: id }],
      },
    });
  }

  async deactivateWithStockPoints(unit: BusinessUnit): Promise<{ stockPoints: number; users: number }> {
    const { id, createdAt: _c, updatedAt: _u, ...data } = unit.snapshot();
    const [, points, users] = await this.prisma.$transaction([
      this.prisma.businessUnit.update({ where: { id }, data }),
      this.prisma.stockPoint.updateMany({ where: { businessUnitId: id, status: 'ACTIVE' }, data: { status: 'INACTIVE' } }),
      this.prisma.user.count({ where: { businessUnitId: id, status: 'ACTIVE' } }),
    ]);
    return { stockPoints: points.count, users };
  }
}

function toDomain(r: BuRecord): BusinessUnit {
  return BusinessUnit.restore({
    id: r.id,
    organizationId: r.organizationId,
    code: r.code,
    name: r.name,
    nif: r.nif,
    address: r.address,
    province: r.province,
    municipality: r.municipality,
    phone: r.phone,
    email: r.email,
    managerUserId: r.managerUserId,
    currency: r.currency,
    requiresInternalTransferApproval: r.requiresInternalTransferApproval,
    blindReceiving: r.blindReceiving,
    allowSelfApproval: r.allowSelfApproval,
    requisitionStockVisible: r.requisitionStockVisible,
    requisitionStockVisibleToOperators: r.requisitionStockVisibleToOperators,
    costVarianceAlertPct: r.costVarianceAlertPct,
    minShelfLifeDays: r.minShelfLifeDays,
    transitAlertDays: r.transitAlertDays,
    adjustmentAutoApproveLimit: Number(r.adjustmentAutoApproveLimit),
    inventoryApprovalLimit: Number(r.inventoryApprovalLimit),
    inventoryTolerancePct: r.inventoryTolerancePct,
    returnApprovalLimit: Number(r.returnApprovalLimit),
    returnAutoApproveTransfers: r.returnAutoApproveTransfers,
    saleTaxRate: Number(r.saleTaxRate),
    salePricesIncludeTax: r.salePricesIncludeTax,
    status: r.status,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  });
}
