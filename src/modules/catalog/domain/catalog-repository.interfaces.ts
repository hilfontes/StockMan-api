import { RecordStatus } from '@/shared/domain/auth-context';
import { Category } from './category.entity';
import { Product } from './product.entity';

export const CATEGORY_REPOSITORY = Symbol('ICategoryRepository');
export const PRODUCT_REPOSITORY = Symbol('IProductRepository');
export const UNIT_OF_MEASURE_REPOSITORY = Symbol('IUnitOfMeasureRepository');
export const CATEGORY_IMAGE_STORAGE = Symbol('ICategoryImageStorage');

export interface CategoryListRow {
  id: string;
  parentId: string | null;
  name: string;
  code: string | null;
  description: string | null;
  hasImage: boolean;
  imageVersion: string | null;
  sortOrder: number;
  status: RecordStatus;
  productCount: number;
  updatedAt: Date;
}

export interface ICategoryRepository {
  findById(organizationId: string, id: string): Promise<Category | null>;
  listAll(organizationId: string, status?: RecordStatus): Promise<CategoryListRow[]>;
  nameExists(organizationId: string, parentId: string | null, name: string, excludeId?: string): Promise<boolean>;
  nextSortOrder(organizationId: string, parentId: string | null): Promise<number>;
  countActiveChildren(id: string): Promise<number>;
  countActiveProducts(id: string): Promise<number>;
  save(category: Category): Promise<void>;
  /** Move os produtos para outra categoria e desativa esta, numa transação (UC-S04 A3). */
  deactivateMovingProducts(category: Category, targetCategoryId: string | null): Promise<number>;
  reorder(organizationId: string, orderedIds: string[]): Promise<void>;
}

export interface ProductListFilter {
  organizationId: string;
  search?: string;
  categoryIds?: string[];
  status?: RecordStatus;
  tracksExpiry?: boolean;
  page: number;
  pageSize: number;
}

export interface ProductListRow {
  id: string;
  sku: string;
  name: string;
  categoryId: string;
  categoryName: string;
  unitCode: string;
  costPrice: number;
  salePrice: number | null;
  tracksExpiry: boolean;
  status: RecordStatus;
}

export interface IProductRepository {
  findById(organizationId: string, id: string): Promise<Product | null>;
  skuExists(organizationId: string, sku: string, excludeId?: string): Promise<boolean>;
  /** Códigos de barras já usados por outros produtos da Organização. */
  barcodesInUse(organizationId: string, codes: string[], excludeId?: string): Promise<string[]>;
  countByPrefix(organizationId: string, prefix: string): Promise<number>;
  list(filter: ProductListFilter): Promise<{ items: ProductListRow[]; total: number }>;
  supplierExists(organizationId: string, supplierId: string): Promise<boolean>;
  save(product: Product, changedById: string): Promise<void>;
}

export interface UnitOfMeasureRow {
  id: string;
  code: string;
  name: string;
  status: RecordStatus;
}

export interface IUnitOfMeasureRepository {
  list(organizationId: string): Promise<UnitOfMeasureRow[]>;
  findById(organizationId: string, id: string): Promise<UnitOfMeasureRow | null>;
  create(organizationId: string, code: string, name: string): Promise<UnitOfMeasureRow>;
}

export type ImageSize = 'sm' | 'md' | 'original';

/** Imagens de categorias guardadas separadamente por Organização (UC-S15 RNF 3). */
export interface ICategoryImageStorage {
  /** Valida (formato, 200×200 mín.), gera miniaturas WebP 96/192 e devolve a chave. */
  store(organizationId: string, file: Buffer): Promise<string>;
  read(organizationId: string, key: string, size: ImageSize): Promise<{ data: Buffer; contentType: string } | null>;
  remove(organizationId: string, key: string): Promise<void>;
}
