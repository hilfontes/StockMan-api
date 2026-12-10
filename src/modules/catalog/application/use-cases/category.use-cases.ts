import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import {
  BusinessRuleViolationError,
  DuplicateValueError,
  EntityNotFoundError,
  InvalidDataError,
} from '@/shared/domain/errors/domain.error';
import { Category, CategoryImageRequiredError } from '../../domain/category.entity';
import {
  CATEGORY_IMAGE_STORAGE,
  CATEGORY_REPOSITORY,
  CategoryListRow,
  ICategoryImageStorage,
  ICategoryRepository,
  ImageSize,
} from '../../domain/catalog-repository.interfaces';
import {
  CategoryResponseDto,
  ChangeCategoryStatusDto,
  CreateCategoryDto,
  ReorderCategoriesDto,
  UpdateCategoryDto,
} from '../dtos/catalog.dtos';

export interface UploadedImage {
  buffer: Buffer;
  size: number;
}

export const MAX_CATEGORY_IMAGE_BYTES = 2 * 1024 * 1024;

function toResponse(c: Category | CategoryListRow): CategoryResponseDto {
  if (c instanceof Category) {
    const s = c.snapshot();
    return {
      id: s.id,
      parentId: s.parentId,
      name: s.name,
      code: s.code,
      description: s.description,
      hasImage: !!s.imageKey,
      imageVersion: s.imageKey ? s.imageKey.slice(0, 8) : null,
      sortOrder: s.sortOrder,
      status: s.status,
    };
  }
  return {
    id: c.id,
    parentId: c.parentId,
    name: c.name,
    code: c.code,
    description: c.description,
    hasImage: c.hasImage,
    imageVersion: c.imageVersion,
    sortOrder: c.sortOrder,
    status: c.status,
    productCount: c.productCount,
  };
}

function assertImage(file?: UploadedImage): void {
  if (file && file.size > MAX_CATEGORY_IMAGE_BYTES) {
    throw new InvalidDataError('A imagem não pode exceder 2 MB', 'IMAGE_TOO_LARGE');
  }
}

/** UC-S04 / UC-S06 — Categorias da Organização (para a faixa circular e filtros). */
@Injectable()
export class ListCategoriesUseCase {
  constructor(@Inject(CATEGORY_REPOSITORY) private readonly categories: ICategoryRepository) {}

  async execute(actor: AuthContext, status?: 'ACTIVE' | 'INACTIVE'): Promise<CategoryResponseDto[]> {
    const rows = await this.categories.listAll(AccessPolicy.organizationOf(actor), status);
    return rows.map(toResponse);
  }
}

/** UC-S04 — Criar categoria (imagem obrigatória no 1.º nível). */
@Injectable()
export class CreateCategoryUseCase {
  constructor(
    @Inject(CATEGORY_REPOSITORY) private readonly categories: ICategoryRepository,
    @Inject(CATEGORY_IMAGE_STORAGE) private readonly images: ICategoryImageStorage,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
  ) {}

  async execute(actor: AuthContext, dto: CreateCategoryDto, file?: UploadedImage): Promise<CategoryResponseDto> {
    const organizationId = AccessPolicy.organizationOf(actor);
    AccessPolicy.assertCanManageCatalog(actor);
    assertImage(file);

    let parent: Category | null = null;
    if (dto.parentId) {
      parent = await this.categories.findById(organizationId, dto.parentId);
      if (!parent) throw new EntityNotFoundError('Category', dto.parentId);
      if (parent.status !== 'ACTIVE') {
        throw new BusinessRuleViolationError('A categoria-mãe está inativa', 'PARENT_CATEGORY_INACTIVE');
      }
    }
    if (!parent && !file) throw new CategoryImageRequiredError();
    if (await this.categories.nameExists(organizationId, parent?.id ?? null, dto.name)) {
      throw new DuplicateValueError('Category', 'name', dto.name);
    }

    const sortOrder = dto.sortOrder ?? (await this.categories.nextSortOrder(organizationId, parent?.id ?? null));
    const imageKey = file ? await this.images.store(organizationId, file.buffer) : null;
    try {
      const category = Category.create({ ...dto, organizationId, sortOrder, imageKey, parent }, randomUUID());
      await this.categories.save(category);
      await this.audit.record({
        organizationId,
        userId: actor.userId,
        action: 'CATEGORY_CREATED',
        entityType: 'Category',
        entityId: category.id,
        after: category.snapshot(),
      });
      return toResponse(category);
    } catch (error) {
      if (imageKey) await this.images.remove(organizationId, imageKey);
      throw error;
    }
  }
}

/** UC-S04 A1 — Editar (nome, código, descrição, ordem, categoria-mãe). */
@Injectable()
export class UpdateCategoryUseCase {
  constructor(
    @Inject(CATEGORY_REPOSITORY) private readonly categories: ICategoryRepository,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
  ) {}

  async execute(actor: AuthContext, id: string, dto: UpdateCategoryDto): Promise<CategoryResponseDto> {
    const organizationId = AccessPolicy.organizationOf(actor);
    AccessPolicy.assertCanManageCatalog(actor);
    const category = await this.categories.findById(organizationId, id);
    if (!category) throw new EntityNotFoundError('Category', id);
    const before = category.snapshot();

    if (dto.parentId !== undefined && dto.parentId !== category.parentId) {
      let parent: Category | null = null;
      if (dto.parentId) {
        parent = await this.categories.findById(organizationId, dto.parentId);
        if (!parent) throw new EntityNotFoundError('Category', dto.parentId);
      }
      category.moveTo(parent, (await this.categories.countActiveChildren(id)) > 0);
    }
    const targetName = dto.name ?? category.name;
    if (
      (dto.name !== undefined || dto.parentId !== undefined) &&
      (await this.categories.nameExists(organizationId, category.parentId, targetName, id))
    ) {
      throw new DuplicateValueError('Category', 'name', targetName);
    }
    category.update(dto);
    await this.categories.save(category);
    await this.audit.record({
      organizationId,
      userId: actor.userId,
      action: 'CATEGORY_UPDATED',
      entityType: 'Category',
      entityId: id,
      before,
      after: category.snapshot(),
    });
    return toResponse(category);
  }
}

/** UC-S04 A2 — Substituir a imagem. */
@Injectable()
export class ReplaceCategoryImageUseCase {
  constructor(
    @Inject(CATEGORY_REPOSITORY) private readonly categories: ICategoryRepository,
    @Inject(CATEGORY_IMAGE_STORAGE) private readonly images: ICategoryImageStorage,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
  ) {}

  async execute(actor: AuthContext, id: string, file?: UploadedImage): Promise<CategoryResponseDto> {
    const organizationId = AccessPolicy.organizationOf(actor);
    AccessPolicy.assertCanManageCatalog(actor);
    if (!file) throw new InvalidDataError('Selecione uma imagem', 'IMAGE_REQUIRED');
    assertImage(file);
    const category = await this.categories.findById(organizationId, id);
    if (!category) throw new EntityNotFoundError('Category', id);

    const key = await this.images.store(organizationId, file.buffer);
    const previous = category.replaceImage(key);
    try {
      await this.categories.save(category);
    } catch (error) {
      await this.images.remove(organizationId, key);
      throw error;
    }
    if (previous) await this.images.remove(organizationId, previous);
    await this.audit.record({
      organizationId,
      userId: actor.userId,
      action: 'CATEGORY_IMAGE_REPLACED',
      entityType: 'Category',
      entityId: id,
      before: { imageKey: previous },
      after: { imageKey: key },
    });
    return toResponse(category);
  }
}

/** UC-S04 A3 — Desativar (movendo produtos) / reativar. */
@Injectable()
export class ChangeCategoryStatusUseCase {
  constructor(
    @Inject(CATEGORY_REPOSITORY) private readonly categories: ICategoryRepository,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
  ) {}

  async execute(actor: AuthContext, id: string, dto: ChangeCategoryStatusDto): Promise<CategoryResponseDto> {
    const organizationId = AccessPolicy.organizationOf(actor);
    AccessPolicy.assertCanManageCatalog(actor);
    const category = await this.categories.findById(organizationId, id);
    if (!category) throw new EntityNotFoundError('Category', id);

    if (dto.status === 'ACTIVE') {
      if (category.parentId) {
        const parent = await this.categories.findById(organizationId, category.parentId);
        if (parent?.status !== 'ACTIVE') {
          throw new BusinessRuleViolationError('Reative primeiro a categoria-mãe', 'PARENT_CATEGORY_INACTIVE');
        }
      }
      category.activate();
      await this.categories.save(category);
    } else {
      let target: Category | null = null;
      if (dto.targetCategoryId) {
        target = await this.categories.findById(organizationId, dto.targetCategoryId);
        if (!target) throw new EntityNotFoundError('Category', dto.targetCategoryId);
        if (target.id === id || target.parentId === id || target.status !== 'ACTIVE') {
          throw new BusinessRuleViolationError('Escolha outra categoria ativa como destino', 'INVALID_TARGET_CATEGORY');
        }
      }
      category.deactivate({
        activeProducts: await this.categories.countActiveProducts(id),
        activeChildren: await this.categories.countActiveChildren(id),
        productsMoved: !!target,
      });
      const moved = await this.categories.deactivateMovingProducts(category, target?.id ?? null);
      await this.audit.record({
        organizationId,
        userId: actor.userId,
        action: 'CATEGORY_DEACTIVATED',
        entityType: 'Category',
        entityId: id,
        after: { status: 'INACTIVE', productsMovedTo: target?.id ?? null, productsMoved: moved },
      });
      return toResponse(category);
    }
    await this.audit.record({
      organizationId,
      userId: actor.userId,
      action: 'CATEGORY_REACTIVATED',
      entityType: 'Category',
      entityId: id,
    });
    return toResponse(category);
  }
}

/** UC-S04 A4 — Reordenar a faixa de categorias (arrastar e largar). */
@Injectable()
export class ReorderCategoriesUseCase {
  constructor(@Inject(CATEGORY_REPOSITORY) private readonly categories: ICategoryRepository) {}

  async execute(actor: AuthContext, dto: ReorderCategoriesDto): Promise<void> {
    const organizationId = AccessPolicy.organizationOf(actor);
    AccessPolicy.assertCanManageCatalog(actor);
    if (new Set(dto.ids).size !== dto.ids.length) {
      throw new InvalidDataError('A lista contém categorias repetidas');
    }
    await this.categories.reorder(organizationId, dto.ids);
  }
}

/** Serve a imagem da categoria, sempre dentro da Organização do utilizador (UC-S15 RNF 3). */
@Injectable()
export class GetCategoryImageUseCase {
  constructor(
    @Inject(CATEGORY_REPOSITORY) private readonly categories: ICategoryRepository,
    @Inject(CATEGORY_IMAGE_STORAGE) private readonly images: ICategoryImageStorage,
  ) {}

  async execute(actor: AuthContext, id: string, size: ImageSize): Promise<{ data: Buffer; contentType: string }> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const category = await this.categories.findById(organizationId, id);
    if (!category?.imageKey) throw new EntityNotFoundError('CategoryImage', id);
    const image = await this.images.read(organizationId, category.imageKey, size);
    if (!image) throw new EntityNotFoundError('CategoryImage', id);
    return image;
  }
}
