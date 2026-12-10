import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Paginated, paginate } from '@/shared/application/dtos/pagination.dto';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import {
  BusinessRuleViolationError,
  DuplicateValueError,
  EntityNotFoundError,
} from '@/shared/domain/errors/domain.error';
import { Product, normalizeSku } from '../../domain/product.entity';
import {
  CATEGORY_REPOSITORY,
  ICategoryRepository,
  IProductRepository,
  IUnitOfMeasureRepository,
  PRODUCT_REPOSITORY,
  ProductListRow,
  UNIT_OF_MEASURE_REPOSITORY,
  UnitOfMeasureRow,
} from '../../domain/catalog-repository.interfaces';
import {
  CreateProductDto,
  CreateUnitOfMeasureDto,
  ListProductsQueryDto,
  ProductResponseDto,
  UpdateProductDto,
} from '../dtos/catalog.dtos';

function toResponse(p: Product): ProductResponseDto {
  const { organizationId: _o, ...rest } = p.snapshot();
  return rest;
}

/** Validações de referências comuns a criar/editar (mesma Organização, registos ativos). */
@Injectable()
export class ProductReferenceValidator {
  constructor(
    @Inject(CATEGORY_REPOSITORY) private readonly categories: ICategoryRepository,
    @Inject(UNIT_OF_MEASURE_REPOSITORY) private readonly units: IUnitOfMeasureRepository,
    @Inject(PRODUCT_REPOSITORY) private readonly products: IProductRepository,
  ) {}

  async validate(organizationId: string, dto: UpdateProductDto, excludeId?: string): Promise<void> {
    if (dto.categoryId) {
      const category = await this.categories.findById(organizationId, dto.categoryId);
      if (!category) throw new EntityNotFoundError('Category', dto.categoryId);
      if (category.status !== 'ACTIVE') {
        throw new BusinessRuleViolationError('A categoria está inativa', 'CATEGORY_INACTIVE');
      }
    }
    if (dto.unitOfMeasureId) {
      const unit = await this.units.findById(organizationId, dto.unitOfMeasureId);
      if (!unit) throw new EntityNotFoundError('UnitOfMeasure', dto.unitOfMeasureId);
      if (unit.status !== 'ACTIVE') {
        throw new BusinessRuleViolationError('A unidade de medida está inativa', 'UNIT_INACTIVE');
      }
    }
    if (dto.preferredSupplierId && !(await this.products.supplierExists(organizationId, dto.preferredSupplierId))) {
      throw new EntityNotFoundError('Supplier', dto.preferredSupplierId);
    }
    if (dto.sku && (await this.products.skuExists(organizationId, normalizeSku(dto.sku), excludeId))) {
      throw new DuplicateValueError('Product', 'sku', normalizeSku(dto.sku));
    }
    if (dto.barcodes?.length) {
      const used = await this.products.barcodesInUse(organizationId, dto.barcodes.map((b) => b.trim()), excludeId);
      if (used.length) throw new DuplicateValueError('Product', 'barcode', used.join(', '));
    }
  }
}

/** Prefixo do SKU automático: código da categoria ou 3 primeiras letras do nome. */
export function skuPrefix(category: { code: string | null; name: string }): string {
  if (category.code) return category.code.toUpperCase();
  const letters = category.name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  return (letters.slice(0, 3) || 'PRD').padEnd(3, 'X');
}

/** UC-S05 — Criar produto (sem imagem). */
@Injectable()
export class CreateProductUseCase {
  constructor(
    @Inject(PRODUCT_REPOSITORY) private readonly products: IProductRepository,
    @Inject(CATEGORY_REPOSITORY) private readonly categories: ICategoryRepository,
    private readonly references: ProductReferenceValidator,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
  ) {}

  async execute(actor: AuthContext, dto: CreateProductDto): Promise<ProductResponseDto> {
    const organizationId = AccessPolicy.organizationOf(actor);
    AccessPolicy.assertCanManageCatalog(actor);
    await this.references.validate(organizationId, dto);

    const sku = dto.sku ?? (await this.generateSku(organizationId, dto.categoryId));
    const product = Product.create({ ...dto, sku, organizationId }, randomUUID());
    await this.products.save(product, actor.userId);
    await this.audit.record({
      organizationId,
      userId: actor.userId,
      action: 'PRODUCT_CREATED',
      entityType: 'Product',
      entityId: product.id,
      after: product.snapshot(),
    });
    return toResponse(product);
  }

  private async generateSku(organizationId: string, categoryId: string): Promise<string> {
    const category = await this.categories.findById(organizationId, categoryId);
    if (!category) throw new EntityNotFoundError('Category', categoryId);
    const prefix = skuPrefix(category);
    let next = (await this.products.countByPrefix(organizationId, prefix)) + 1;
    for (let attempt = 0; attempt < 50; attempt++, next++) {
      const candidate = `${prefix}-${String(next).padStart(4, '0')}`;
      if (!(await this.products.skuExists(organizationId, candidate))) return candidate;
    }
    return `${prefix}-${randomUUID().slice(0, 8).toUpperCase()}`;
  }
}

/** UC-S05 A1 — Editar produto (SKU e unidade bloqueados após movimentos; custo com histórico). */
@Injectable()
export class UpdateProductUseCase {
  constructor(
    @Inject(PRODUCT_REPOSITORY) private readonly products: IProductRepository,
    private readonly references: ProductReferenceValidator,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
  ) {}

  async execute(actor: AuthContext, id: string, dto: UpdateProductDto): Promise<ProductResponseDto> {
    const organizationId = AccessPolicy.organizationOf(actor);
    AccessPolicy.assertCanManageCatalog(actor);
    const product = await this.products.findById(organizationId, id);
    if (!product) throw new EntityNotFoundError('Product', id);
    await this.references.validate(organizationId, dto, id);

    const before = product.snapshot();
    product.update(dto);
    await this.products.save(product, actor.userId);
    await this.audit.record({
      organizationId,
      userId: actor.userId,
      action: 'PRODUCT_UPDATED',
      entityType: 'Product',
      entityId: id,
      before,
      after: product.snapshot(),
    });
    return toResponse(product);
  }
}

/** UC-S05 A2 — Desativar / reativar produto. */
@Injectable()
export class ChangeProductStatusUseCase {
  constructor(
    @Inject(PRODUCT_REPOSITORY) private readonly products: IProductRepository,
    @Inject(CATEGORY_REPOSITORY) private readonly categories: ICategoryRepository,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
  ) {}

  async execute(actor: AuthContext, id: string, status: 'ACTIVE' | 'INACTIVE'): Promise<ProductResponseDto> {
    const organizationId = AccessPolicy.organizationOf(actor);
    AccessPolicy.assertCanManageCatalog(actor);
    const product = await this.products.findById(organizationId, id);
    if (!product) throw new EntityNotFoundError('Product', id);
    if (status === 'ACTIVE') {
      const category = await this.categories.findById(organizationId, product.categoryId);
      if (category?.status !== 'ACTIVE') {
        throw new BusinessRuleViolationError('A categoria do produto está inativa; altere-a primeiro', 'CATEGORY_INACTIVE');
      }
    }
    product.changeStatus(status);
    await this.products.save(product, actor.userId);
    await this.audit.record({
      organizationId,
      userId: actor.userId,
      action: status === 'ACTIVE' ? 'PRODUCT_REACTIVATED' : 'PRODUCT_DEACTIVATED',
      entityType: 'Product',
      entityId: id,
    });
    return toResponse(product);
  }
}

/** UC-S05 — Lista do catálogo (sem quantidades; ver UC-S06 para stock). */
@Injectable()
export class ListProductsUseCase {
  constructor(
    @Inject(PRODUCT_REPOSITORY) private readonly products: IProductRepository,
    @Inject(CATEGORY_REPOSITORY) private readonly categories: ICategoryRepository,
  ) {}

  async execute(actor: AuthContext, query: ListProductsQueryDto): Promise<Paginated<ProductListRow>> {
    const organizationId = AccessPolicy.organizationOf(actor);
    let categoryIds: string[] | undefined;
    if (query.categoryId) {
      const all = await this.categories.listAll(organizationId);
      categoryIds = [query.categoryId, ...all.filter((c) => c.parentId === query.categoryId).map((c) => c.id)];
    }
    const { items, total } = await this.products.list({
      organizationId,
      search: query.search?.trim() || undefined,
      status: query.status,
      categoryIds,
      tracksExpiry: query.tracksExpiry,
      page: query.page,
      pageSize: query.pageSize,
    });
    return paginate(items, total, query);
  }
}

@Injectable()
export class GetProductUseCase {
  constructor(@Inject(PRODUCT_REPOSITORY) private readonly products: IProductRepository) {}

  async execute(actor: AuthContext, id: string): Promise<ProductResponseDto> {
    const product = await this.products.findById(AccessPolicy.organizationOf(actor), id);
    if (!product) throw new EntityNotFoundError('Product', id);
    return toResponse(product);
  }
}

// ---------------------------------------------------------------- Unidades de medida

@Injectable()
export class ListUnitsOfMeasureUseCase {
  constructor(@Inject(UNIT_OF_MEASURE_REPOSITORY) private readonly units: IUnitOfMeasureRepository) {}

  execute(actor: AuthContext): Promise<UnitOfMeasureRow[]> {
    return this.units.list(AccessPolicy.organizationOf(actor));
  }
}

@Injectable()
export class CreateUnitOfMeasureUseCase {
  constructor(
    @Inject(UNIT_OF_MEASURE_REPOSITORY) private readonly units: IUnitOfMeasureRepository,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
  ) {}

  async execute(actor: AuthContext, dto: CreateUnitOfMeasureDto): Promise<UnitOfMeasureRow> {
    const organizationId = AccessPolicy.organizationOf(actor);
    AccessPolicy.assertCanManageCatalog(actor);
    const unit = await this.units.create(organizationId, dto.code.trim().toUpperCase(), dto.name.trim());
    await this.audit.record({
      organizationId,
      userId: actor.userId,
      action: 'UNIT_OF_MEASURE_CREATED',
      entityType: 'UnitOfMeasure',
      entityId: unit.id,
      after: unit,
    });
    return unit;
  }
}
