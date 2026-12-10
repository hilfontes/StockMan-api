import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DuplicateValueError } from '@/shared/domain/errors/domain.error';
import { PrismaService } from '@/shared/infrastructure/database/prisma.service';
import { uniqueViolationFields } from '@/shared/infrastructure/database/prisma-errors';
import { Product } from '../domain/product.entity';
import {
  IProductRepository,
  ProductListFilter,
  ProductListRow,
} from '../domain/catalog-repository.interfaces';

const productInclude = { barcodes: true, packagings: true } satisfies Prisma.ProductInclude;
type ProductRecord = Prisma.ProductGetPayload<{ include: typeof productInclude }>;

@Injectable()
export class ProductPrismaRepository implements IProductRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(organizationId: string, id: string): Promise<Product | null> {
    const row = await this.prisma.product.findFirst({ where: { id, organizationId }, include: productInclude });
    return row ? toDomain(row) : null;
  }

  async skuExists(organizationId: string, sku: string, excludeId?: string): Promise<boolean> {
    const count = await this.prisma.product.count({
      where: { organizationId, sku, ...(excludeId ? { id: { not: excludeId } } : {}) },
    });
    return count > 0;
  }

  async barcodesInUse(organizationId: string, codes: string[], excludeId?: string): Promise<string[]> {
    if (codes.length === 0) return [];
    const rows = await this.prisma.productBarcode.findMany({
      where: { organizationId, code: { in: codes }, ...(excludeId ? { productId: { not: excludeId } } : {}) },
      select: { code: true },
    });
    return rows.map((r) => r.code);
  }

  countByPrefix(organizationId: string, prefix: string): Promise<number> {
    return this.prisma.product.count({ where: { organizationId, sku: { startsWith: `${prefix}-` } } });
  }

  async list(filter: ProductListFilter): Promise<{ items: ProductListRow[]; total: number }> {
    const where: Prisma.ProductWhereInput = {
      organizationId: filter.organizationId,
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.categoryIds ? { categoryId: { in: filter.categoryIds } } : {}),
      ...(filter.tracksExpiry !== undefined ? { tracksExpiry: filter.tracksExpiry } : {}),
      ...(filter.search
        ? {
            OR: [
              { name: { contains: filter.search, mode: 'insensitive' } },
              { sku: { contains: filter.search, mode: 'insensitive' } },
              { barcodes: { some: { code: filter.search } } },
            ],
          }
        : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.product.findMany({
        where,
        orderBy: { name: 'asc' },
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
        include: { category: { select: { name: true } }, unitOfMeasure: { select: { code: true } } },
      }),
      this.prisma.product.count({ where }),
    ]);
    return {
      total,
      items: rows.map((r) => ({
        id: r.id,
        sku: r.sku,
        name: r.name,
        categoryId: r.categoryId,
        categoryName: r.category.name,
        unitCode: r.unitOfMeasure.code,
        costPrice: Number(r.costPrice),
        salePrice: r.salePrice === null ? null : Number(r.salePrice),
        tracksExpiry: r.tracksExpiry,
        status: r.status,
      })),
    };
  }

  async supplierExists(organizationId: string, supplierId: string): Promise<boolean> {
    return (await this.prisma.supplier.count({ where: { id: supplierId, organizationId, status: 'ACTIVE' } })) > 0;
  }

  async save(product: Product, changedById: string): Promise<void> {
    const s = product.snapshot();
    const costChange = product.takeCostChange();
    const data = {
      organizationId: s.organizationId,
      categoryId: s.categoryId,
      unitOfMeasureId: s.unitOfMeasureId,
      preferredSupplierId: s.preferredSupplierId,
      sku: s.sku,
      name: s.name,
      description: s.description,
      brand: s.brand,
      costPrice: s.costPrice,
      salePrice: s.salePrice,
      vatRate: s.vatRate,
      tracksExpiry: s.tracksExpiry,
      expiryAlertDays: s.expiryAlertDays,
      defaultMinStock: s.defaultMinStock,
      defaultMaxStock: s.defaultMaxStock,
      status: s.status,
    };
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.product.upsert({ where: { id: s.id }, create: { id: s.id, ...data }, update: data });
        await tx.productBarcode.deleteMany({ where: { productId: s.id } });
        if (s.barcodes.length) {
          await tx.productBarcode.createMany({
            data: s.barcodes.map((code) => ({ organizationId: s.organizationId, productId: s.id, code })),
          });
        }
        await tx.productPackaging.deleteMany({ where: { productId: s.id } });
        if (s.packagings.length) {
          await tx.productPackaging.createMany({ data: s.packagings.map((p) => ({ productId: s.id, ...p })) });
        }
        if (costChange) {
          await tx.productCostHistory.create({
            data: { productId: s.id, oldCost: costChange.oldCost, newCost: costChange.newCost, changedById },
          });
        }
      });
    } catch (error: unknown) {
      const fields = uniqueViolationFields(error);
      if (fields?.includes('sku')) throw new DuplicateValueError('Product', 'sku', s.sku);
      if (fields) throw new DuplicateValueError('Product', 'barcode', s.barcodes.join(', '));
      throw error;
    }
  }
}

function toDomain(r: ProductRecord): Product {
  return Product.restore({
    id: r.id,
    organizationId: r.organizationId,
    categoryId: r.categoryId,
    unitOfMeasureId: r.unitOfMeasureId,
    preferredSupplierId: r.preferredSupplierId,
    sku: r.sku,
    name: r.name,
    description: r.description,
    brand: r.brand,
    costPrice: Number(r.costPrice),
    salePrice: r.salePrice === null ? null : Number(r.salePrice),
    vatRate: r.vatRate === null ? null : Number(r.vatRate),
    tracksExpiry: r.tracksExpiry,
    expiryAlertDays: r.expiryAlertDays,
    defaultMinStock: Number(r.defaultMinStock),
    defaultMaxStock: r.defaultMaxStock === null ? null : Number(r.defaultMaxStock),
    barcodes: r.barcodes.map((b) => b.code),
    packagings: r.packagings.map((p) => ({ name: p.name, factor: Number(p.factor) })),
    hasMovements: r.hasMovements,
    status: r.status,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  });
}
