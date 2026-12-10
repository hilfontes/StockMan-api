import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/shared/infrastructure/database/prisma.service';
import type { ExistingProduct, ImportLookups } from '../application/import/product-import.validator';

/** Carrega de uma vez os dados da Organização usados para validar a importação de produtos. */
@Injectable()
export class ProductImportPrismaLookup {
  constructor(private readonly prisma: PrismaService) {}

  async load(organizationId: string): Promise<ImportLookups> {
    const [categories, units, suppliers, products, barcodes] = await Promise.all([
      this.prisma.category.findMany({ where: { organizationId }, select: { id: true, code: true, name: true, parentId: true, status: true } }),
      this.prisma.unitOfMeasure.findMany({ where: { organizationId }, select: { id: true, code: true, name: true, status: true } }),
      this.prisma.supplier.findMany({ where: { organizationId }, select: { id: true, code: true, nif: true, name: true, status: true } }),
      this.prisma.product.findMany({ where: { organizationId }, include: { barcodes: { select: { code: true } }, packagings: { select: { name: true, factor: true } } } }),
      this.prisma.productBarcode.findMany({ where: { organizationId }, select: { code: true, productId: true } }),
    ]);
    const productsBySku = new Map<string, ExistingProduct>();
    for (const p of products) {
      productsBySku.set(p.sku, {
        id: p.id,
        sku: p.sku,
        name: p.name,
        categoryId: p.categoryId,
        unitOfMeasureId: p.unitOfMeasureId,
        preferredSupplierId: p.preferredSupplierId,
        description: p.description,
        brand: p.brand,
        costPrice: Number(p.costPrice),
        salePrice: p.salePrice === null ? null : Number(p.salePrice),
        vatRate: p.vatRate === null ? null : Number(p.vatRate),
        tracksExpiry: p.tracksExpiry,
        expiryAlertDays: p.expiryAlertDays,
        defaultMinStock: Number(p.defaultMinStock),
        defaultMaxStock: p.defaultMaxStock === null ? null : Number(p.defaultMaxStock),
        barcodes: p.barcodes.map((b) => b.code),
        packagings: p.packagings.map((k) => ({ name: k.name, factor: Number(k.factor) })),
        hasMovements: p.hasMovements,
        status: p.status,
      });
    }
    return {
      categories,
      units,
      suppliers,
      productsBySku,
      barcodeOwners: new Map(barcodes.map((b) => [b.code, b.productId])),
    };
  }
}
