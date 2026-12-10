import { Injectable } from '@nestjs/common';
import { Category as CategoryRecord } from '@prisma/client';
import { RecordStatus } from '@/shared/domain/auth-context';
import { DuplicateValueError } from '@/shared/domain/errors/domain.error';
import { PrismaService } from '@/shared/infrastructure/database/prisma.service';
import { uniqueViolationFields } from '@/shared/infrastructure/database/prisma-errors';
import { Category } from '../domain/category.entity';
import { CategoryListRow, ICategoryRepository } from '../domain/catalog-repository.interfaces';

@Injectable()
export class CategoryPrismaRepository implements ICategoryRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(organizationId: string, id: string): Promise<Category | null> {
    const row = await this.prisma.category.findFirst({ where: { id, organizationId } });
    return row ? toDomain(row) : null;
  }

  async listAll(organizationId: string, status?: RecordStatus): Promise<CategoryListRow[]> {
    const rows = await this.prisma.category.findMany({
      where: { organizationId, ...(status ? { status } : {}) },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: { _count: { select: { products: { where: { status: 'ACTIVE' } } } } },
    });
    return rows.map((r) => ({
      id: r.id,
      parentId: r.parentId,
      name: r.name,
      code: r.code,
      description: r.description,
      hasImage: !!r.imageKey,
      imageVersion: r.imageKey ? r.imageKey.slice(0, 8) : null,
      sortOrder: r.sortOrder,
      status: r.status,
      productCount: r._count.products,
      updatedAt: r.updatedAt,
    }));
  }

  async nameExists(organizationId: string, parentId: string | null, name: string, excludeId?: string): Promise<boolean> {
    const count = await this.prisma.category.count({
      where: {
        organizationId,
        parentId,
        name: { equals: name.trim(), mode: 'insensitive' },
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
    });
    return count > 0;
  }

  async nextSortOrder(organizationId: string, parentId: string | null): Promise<number> {
    const agg = await this.prisma.category.aggregate({ where: { organizationId, parentId }, _max: { sortOrder: true } });
    return (agg._max.sortOrder ?? -1) + 1;
  }

  countActiveChildren(id: string): Promise<number> {
    return this.prisma.category.count({ where: { parentId: id, status: 'ACTIVE' } });
  }

  countActiveProducts(id: string): Promise<number> {
    return this.prisma.product.count({ where: { categoryId: id, status: 'ACTIVE' } });
  }

  async save(category: Category): Promise<void> {
    const { id, createdAt: _c, updatedAt: _u, ...data } = category.snapshot();
    try {
      await this.prisma.category.upsert({ where: { id }, create: { id, ...data }, update: data });
    } catch (error: unknown) {
      if (uniqueViolationFields(error)) throw new DuplicateValueError('Category', 'code', category.code ?? '');
      throw error;
    }
  }

  async deactivateMovingProducts(category: Category, targetCategoryId: string | null): Promise<number> {
    const { id, status } = category.snapshot();
    return this.prisma.$transaction(async (tx) => {
      let moved = 0;
      if (targetCategoryId) {
        const res = await tx.product.updateMany({ where: { categoryId: id, status: 'ACTIVE' }, data: { categoryId: targetCategoryId } });
        moved = res.count;
      }
      await tx.category.update({ where: { id }, data: { status } });
      return moved;
    });
  }

  async reorder(organizationId: string, orderedIds: string[]): Promise<void> {
    await this.prisma.$transaction(
      orderedIds.map((id, index) =>
        this.prisma.category.updateMany({ where: { id, organizationId }, data: { sortOrder: index } }),
      ),
    );
  }
}

function toDomain(r: CategoryRecord): Category {
  return Category.restore({
    id: r.id,
    organizationId: r.organizationId,
    parentId: r.parentId,
    name: r.name,
    code: r.code,
    description: r.description,
    imageKey: r.imageKey,
    sortOrder: r.sortOrder,
    status: r.status,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  });
}
