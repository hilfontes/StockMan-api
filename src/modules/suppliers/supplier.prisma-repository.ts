import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { RecordStatus } from '@/shared/domain/auth-context';
import { DuplicateValueError } from '@/shared/domain/errors/domain.error';
import { PrismaService } from '@/shared/infrastructure/database/prisma.service';
import { uniqueViolationFields } from '@/shared/infrastructure/database/prisma-errors';
import { ISupplierRepository, SupplierData, SupplierListRow, SupplierRecord } from './supplier.types';

@Injectable()
export class SupplierPrismaRepository implements ISupplierRepository {
  constructor(private readonly prisma: PrismaService) {}

  async list(f: { organizationId: string; search?: string; status?: RecordStatus; page: number; pageSize: number }) {
    const where: Prisma.SupplierWhereInput = { organizationId: f.organizationId };
    if (f.status) where.status = f.status;
    if (f.search) {
      const s = f.search.trim();
      where.OR = [
        { name: { contains: s, mode: 'insensitive' } },
        { code: { contains: s, mode: 'insensitive' } },
        { nif: { contains: s, mode: 'insensitive' } },
        { contactName: { contains: s, mode: 'insensitive' } },
      ];
    }
    const [rows, total] = await Promise.all([
      this.prisma.supplier.findMany({
        where,
        orderBy: [{ status: 'asc' }, { name: 'asc' }],
        skip: (f.page - 1) * f.pageSize,
        take: f.pageSize,
        include: {
          _count: { select: { products: true } },
          receipts: { where: { status: 'CONFIRMED' }, orderBy: { confirmedAt: 'desc' }, take: 1, select: { confirmedAt: true } },
        },
      }),
      this.prisma.supplier.count({ where }),
    ]);
    const items: SupplierListRow[] = rows.map(({ _count, receipts, ...s }) => ({
      ...s,
      productCount: _count.products,
      lastReceiptAt: receipts[0]?.confirmedAt ?? null,
    }));
    return { items, total };
  }

  find(organizationId: string, id: string): Promise<SupplierRecord | null> {
    return this.prisma.supplier.findFirst({ where: { id, organizationId } });
  }

  async nextCode(organizationId: string): Promise<string> {
    const rows = await this.prisma.supplier.findMany({
      where: { organizationId, code: { startsWith: 'FOR-' } },
      select: { code: true },
    });
    const max = rows.reduce((m, r) => Math.max(m, Number.parseInt(r.code.slice(4), 10) || 0), 0);
    return `FOR-${String(max + 1).padStart(4, '0')}`;
  }

  async create(organizationId: string, data: SupplierData): Promise<SupplierRecord> {
    try {
      return await this.prisma.supplier.create({ data: { organizationId, ...data } });
    } catch (error: unknown) {
      throw mapUnique(error, data);
    }
  }

  async update(organizationId: string, id: string, data: Partial<SupplierData>): Promise<SupplierRecord> {
    try {
      await this.prisma.supplier.updateMany({ where: { id, organizationId }, data });
    } catch (error: unknown) {
      throw mapUnique(error, data);
    }
    return this.prisma.supplier.findFirstOrThrow({ where: { id, organizationId } });
  }

  async changeStatus(organizationId: string, id: string, status: RecordStatus): Promise<SupplierRecord> {
    await this.prisma.supplier.updateMany({ where: { id, organizationId }, data: { status } });
    return this.prisma.supplier.findFirstOrThrow({ where: { id, organizationId } });
  }
}

function mapUnique(error: unknown, data: Partial<SupplierData>): unknown {
  const fields = uniqueViolationFields(error);
  if (fields?.includes('nif')) return new DuplicateValueError('fornecedor', 'NIF', data.nif ?? '');
  if (fields?.includes('code')) return new DuplicateValueError('fornecedor', 'código', data.code ?? '');
  return error;
}
