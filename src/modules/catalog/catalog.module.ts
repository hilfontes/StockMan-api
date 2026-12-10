import { Module } from '@nestjs/common';
import {
  ChangeCategoryStatusUseCase,
  CreateCategoryUseCase,
  GetCategoryImageUseCase,
  ListCategoriesUseCase,
  ReorderCategoriesUseCase,
  ReplaceCategoryImageUseCase,
  UpdateCategoryUseCase,
} from './application/use-cases/category.use-cases';
import {
  ChangeProductStatusUseCase,
  CreateProductUseCase,
  CreateUnitOfMeasureUseCase,
  GetProductUseCase,
  ListProductsUseCase,
  ListUnitsOfMeasureUseCase,
  ProductReferenceValidator,
  UpdateProductUseCase,
} from './application/use-cases/product.use-cases';
import {
  CATEGORY_IMAGE_STORAGE,
  CATEGORY_REPOSITORY,
  PRODUCT_REPOSITORY,
  UNIT_OF_MEASURE_REPOSITORY,
} from './domain/catalog-repository.interfaces';
import {
  ImportProductsUseCase,
  PreviewProductImportUseCase,
  ProductImportTemplateUseCase,
} from './application/import/product-import.use-cases';
import { ProductImportPrismaLookup } from './infrastructure/product-import.prisma-lookup';
import { CategoryPrismaRepository } from './infrastructure/category.prisma-repository';
import { ProductPrismaRepository } from './infrastructure/product.prisma-repository';
import { SharpCategoryImageStorage } from './infrastructure/sharp-category-image.storage';
import { UnitOfMeasurePrismaRepository } from './infrastructure/unit-of-measure.prisma-repository';
import { CategoriesController } from './presentation/categories.controller';
import { ProductsController, UnitsOfMeasureController } from './presentation/products.controller';

/** Catálogo da Organização (UC-S04, UC-S05): categorias com imagem, produtos sem imagem. */
@Module({
  controllers: [CategoriesController, ProductsController, UnitsOfMeasureController],
  providers: [
    ListCategoriesUseCase,
    CreateCategoryUseCase,
    UpdateCategoryUseCase,
    ReplaceCategoryImageUseCase,
    ChangeCategoryStatusUseCase,
    ReorderCategoriesUseCase,
    GetCategoryImageUseCase,
    ProductReferenceValidator,
    ListProductsUseCase,
    GetProductUseCase,
    CreateProductUseCase,
    UpdateProductUseCase,
    ChangeProductStatusUseCase,
    ListUnitsOfMeasureUseCase,
    CreateUnitOfMeasureUseCase,
    ProductImportPrismaLookup,
    ProductImportTemplateUseCase,
    PreviewProductImportUseCase,
    ImportProductsUseCase,
    { provide: CATEGORY_REPOSITORY, useClass: CategoryPrismaRepository },
    { provide: PRODUCT_REPOSITORY, useClass: ProductPrismaRepository },
    { provide: UNIT_OF_MEASURE_REPOSITORY, useClass: UnitOfMeasurePrismaRepository },
    { provide: CATEGORY_IMAGE_STORAGE, useClass: SharpCategoryImageStorage },
  ],
  exports: [CATEGORY_REPOSITORY, PRODUCT_REPOSITORY],
})
export class CatalogModule {}
