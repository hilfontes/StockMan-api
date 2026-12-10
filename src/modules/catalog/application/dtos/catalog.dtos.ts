import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '@/shared/application/dtos/pagination.dto';
import { RecordStatus } from '@/shared/domain/auth-context';

/** Campos multipart chegam como texto: "" passa a undefined. */
const emptyToUndefined = ({ value }: { value: unknown }) => (value === '' ? undefined : value);
/** "" ou "null" em multipart/JSON significa "remover". */
const emptyToNull = ({ value }: { value: unknown }) => (value === '' || value === 'null' ? null : value);
/**
 * Lê o valor original da query: com enableImplicitConversion, `value` já chega convertido
 * por Boolean("false") === true, pelo que "false" seria interpretado como verdadeiro.
 */
const toBoolean = ({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
  const raw = obj[key];
  return raw === 'true' || raw === true ? true : raw === 'false' || raw === false ? false : raw;
};

// ---------------------------------------------------------------- Categorias (UC-S04)

export class CreateCategoryDto {
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(80) name: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @Matches(/^[A-Za-z0-9-]{2,10}$/) code?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(250) description?: string;
  @ApiPropertyOptional({ description: 'Categoria-mãe (cria uma subcategoria)' })
  @IsOptional() @Transform(emptyToUndefined) @IsUUID()
  parentId?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @Type(() => Number) @IsInt() @Min(0) sortOrder?: number;
}

export class UpdateCategoryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(2) @MaxLength(80) name?: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(emptyToNull) @IsString() @Matches(/^[A-Za-z0-9-]{2,10}$/) code?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(250) description?: string | null;
  @ApiPropertyOptional({ nullable: true, description: 'null = passa a categoria de 1.º nível' })
  @IsOptional() @Transform(emptyToNull) @IsUUID()
  parentId?: string | null;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) sortOrder?: number;
}

export class ChangeCategoryStatusDto {
  @ApiProperty({ enum: ['ACTIVE', 'INACTIVE'] }) @IsIn(['ACTIVE', 'INACTIVE']) status: RecordStatus;
  @ApiPropertyOptional({ description: 'Obrigatório ao desativar uma categoria com produtos ativos' })
  @IsOptional() @IsUUID()
  targetCategoryId?: string;
}

export class ReorderCategoriesDto {
  @ApiProperty({ type: [String], description: 'IDs pela nova ordem' })
  @IsArray() @ArrayMaxSize(500) @IsUUID('all', { each: true })
  ids: string[];
}

export class CategoryImageQueryDto {
  @ApiPropertyOptional({ enum: ['sm', 'md', 'original'], default: 'md' })
  @IsOptional() @IsIn(['sm', 'md', 'original'])
  size?: 'sm' | 'md' | 'original';
}

export class ListCategoriesQueryDto {
  @ApiPropertyOptional({ enum: ['ACTIVE', 'INACTIVE'] }) @IsOptional() @IsIn(['ACTIVE', 'INACTIVE']) status?: RecordStatus;
}

export class CategoryResponseDto {
  @ApiProperty() id: string;
  @ApiPropertyOptional({ nullable: true }) parentId: string | null;
  @ApiProperty() name: string;
  @ApiPropertyOptional({ nullable: true }) code: string | null;
  @ApiPropertyOptional({ nullable: true }) description: string | null;
  @ApiProperty() hasImage: boolean;
  @ApiPropertyOptional({ nullable: true, description: 'Muda sempre que a imagem muda (cache-busting)' }) imageVersion: string | null;
  @ApiProperty() sortOrder: number;
  @ApiProperty() status: RecordStatus;
  @ApiPropertyOptional() productCount?: number;
}

// ---------------------------------------------------------------- Unidades de medida

export class CreateUnitOfMeasureDto {
  @ApiProperty() @IsString() @Matches(/^[A-Za-z0-9]{1,6}$/) code: string;
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(40) name: string;
}

// ---------------------------------------------------------------- Produtos (UC-S05)

export class ProductPackagingDto {
  @ApiProperty({ example: 'Caixa 12' }) @IsString() @MinLength(1) @MaxLength(40) name: string;
  @ApiProperty({ example: 12 }) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001) factor: number;
}

export class UpdateProductDto {
  @ApiPropertyOptional({ description: 'Bloqueado após o primeiro movimento' }) @IsOptional() @IsString() @Length(1, 40) sku?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(2) @MaxLength(150) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() categoryId?: string;
  @ApiPropertyOptional({ description: 'Bloqueada após o primeiro movimento' }) @IsOptional() @IsUUID() unitOfMeasureId?: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(emptyToNull) @IsUUID() preferredSupplierId?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @MaxLength(1000) description?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @MaxLength(80) brand?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) costPrice?: number;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) salePrice?: number | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100) vatRate?: number | null;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() tracksExpiry?: boolean;
  @ApiPropertyOptional({ default: 7 }) @IsOptional() @IsInt() @Min(0) @Max(365) expiryAlertDays?: number;
  @ApiPropertyOptional({ default: 0 }) @IsOptional() @IsNumber({ maxDecimalPlaces: 3 }) @Min(0) defaultMinStock?: number;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsNumber({ maxDecimalPlaces: 3 }) @Min(0) defaultMaxStock?: number | null;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @Length(4, 40, { each: true }) barcodes?: string[];
  @ApiPropertyOptional({ type: [ProductPackagingDto] })
  @IsOptional() @IsArray() @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => ProductPackagingDto)
  packagings?: ProductPackagingDto[];
}

export class CreateProductDto extends UpdateProductDto {
  @ApiPropertyOptional({ description: 'Vazio = gerado automaticamente a partir da categoria' })
  @IsOptional() @Transform(emptyToUndefined) @IsString() @Length(1, 40)
  declare sku?: string;
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(150) declare name: string;
  @ApiProperty() @IsUUID() declare categoryId: string;
  @ApiProperty() @IsUUID() declare unitOfMeasureId: string;
  @ApiProperty() @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) declare costPrice: number;
}

export class ChangeProductStatusDto {
  @ApiProperty({ enum: ['ACTIVE', 'INACTIVE'] }) @IsIn(['ACTIVE', 'INACTIVE']) status: RecordStatus;
}

export class ListProductsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Inclui as subcategorias' }) @IsOptional() @IsUUID() categoryId?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(toBoolean) @IsBoolean() tracksExpiry?: boolean;
}

export class ProductPackagingResponseDto {
  @ApiProperty() name: string;
  @ApiProperty() factor: number;
}

export class ProductResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty() categoryId: string;
  @ApiProperty() unitOfMeasureId: string;
  @ApiPropertyOptional({ nullable: true }) preferredSupplierId: string | null;
  @ApiPropertyOptional({ nullable: true }) description: string | null;
  @ApiPropertyOptional({ nullable: true }) brand: string | null;
  @ApiProperty() costPrice: number;
  @ApiPropertyOptional({ nullable: true }) salePrice: number | null;
  @ApiPropertyOptional({ nullable: true }) vatRate: number | null;
  @ApiProperty() tracksExpiry: boolean;
  @ApiProperty() expiryAlertDays: number;
  @ApiProperty() defaultMinStock: number;
  @ApiPropertyOptional({ nullable: true }) defaultMaxStock: number | null;
  @ApiProperty({ type: [String] }) barcodes: string[];
  @ApiProperty({ type: [ProductPackagingResponseDto] }) packagings: ProductPackagingResponseDto[];
  @ApiProperty({ description: 'SKU e unidade ficam bloqueados quando true' }) hasMovements: boolean;
  @ApiProperty() status: RecordStatus;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

