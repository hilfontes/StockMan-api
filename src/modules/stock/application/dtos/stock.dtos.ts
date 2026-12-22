import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsString,
  Max,
  MaxLength,
  IsOptional,
  IsUUID,
  Min,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '@/shared/application/dtos/pagination.dto';
import { STOCK_TABS, StockTab } from '../../domain/stock-status';
import { STOCK_SORT_FIELDS, StockSortField } from '../../domain/stock-query.repository.interface';

/**
 * Lê o valor original da query: com enableImplicitConversion, `value` já chega convertido
 * por Boolean("false") === true, pelo que "false" seria interpretado como verdadeiro.
 */
const toBoolean = ({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
  const raw = obj[key];
  return raw === 'true' || raw === true ? true : raw === 'false' || raw === false ? false : raw;
};

/** Contexto ativo (seletor do menu lateral). Sem valores = todos os pontos acessíveis. */
export class StockContextQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID() businessUnitId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() stockPointId?: string;
}

export class ListStockQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID() businessUnitId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() stockPointId?: string;
  @ApiPropertyOptional({ enum: STOCK_TABS, default: 'ALL' }) @IsOptional() @IsIn(STOCK_TABS) tab?: StockTab;
  @ApiPropertyOptional({ description: 'Inclui subcategorias' }) @IsOptional() @IsUUID() categoryId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() supplierId?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(toBoolean) @IsBoolean() tracksExpiry?: boolean;
  @ApiPropertyOptional({ description: 'Último movimento desde (AAAA-MM-DD)' }) @IsOptional() @IsDateString() from?: string;
  @ApiPropertyOptional({ description: 'Último movimento até (AAAA-MM-DD, inclusive)' }) @IsOptional() @IsDateString() to?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsNumber() @Min(0) minValue?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsNumber() @Min(0) maxValue?: number;
  @ApiPropertyOptional({ enum: STOCK_SORT_FIELDS }) @IsOptional() @IsIn(STOCK_SORT_FIELDS) sort?: StockSortField;
  @ApiPropertyOptional({ enum: ['asc', 'desc'] }) @IsOptional() @IsIn(['asc', 'desc']) order?: 'asc' | 'desc';
}

export class StockParameterItemDto {
  @ApiProperty() @IsUUID() stockPointId: string;
  @ApiProperty() @IsUUID() productId: string;
  @ApiPropertyOptional({ nullable: true, description: 'null = usa o mínimo do produto' })
  @IsOptional() @IsNumber({ maxDecimalPlaces: 3 }) @Min(0)
  minStock: number | null;
  @ApiPropertyOptional({ nullable: true, description: 'null = usa o máximo do produto' })
  @IsOptional() @IsNumber({ maxDecimalPlaces: 3 }) @Min(0)
  maxStock: number | null;
}

export class SetStockParametersDto {
  @ApiProperty({ type: [StockParameterItemDto] })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => StockParameterItemDto)
  items: StockParameterItemDto[];
}

const MOVEMENT_TYPES = [
  'INITIAL_STOCK',
  'SUPPLIER_RECEIPT',
  'TRANSFER_SHIPMENT',
  'TRANSFER_RECEIPT',
  'TRANSFER_DISCREPANCY',
  'INVENTORY_ADJUSTMENT',
  'ADJUSTMENT',
  'SUPPLIER_RETURN',
  'RETURN_RECEIPT',
  'SALE',
  'SALE_CANCELLATION',
  'REVERSAL',
] as const;

const emptyToUndefined = ({ value }: { value: unknown }) => (value === '' || value === null ? undefined : value);

/** UC-S10 — filtros da consulta de movimentos (Kardex). */
export class ListMovementsQueryDto {
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @ApiPropertyOptional({ default: 50 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) pageSize = 50;
  @ApiPropertyOptional({ description: 'Por omissão: últimos 30 dias' }) @IsOptional() @Transform(emptyToUndefined) @IsDateString() from?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsDateString() to?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsUUID() businessUnitId?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsUUID() stockPointId?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsUUID() productId?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsUUID() categoryId?: string;
  @ApiPropertyOptional({ enum: MOVEMENT_TYPES, description: 'Um ou mais, separados por vírgula' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' && value ? value.split(',') : undefined))
  @IsArray() @IsIn(MOVEMENT_TYPES, { each: true })
  type?: string[];
  @ApiPropertyOptional({ enum: ['IN', 'OUT'] }) @IsOptional() @Transform(emptyToUndefined) @IsIn(['IN', 'OUT']) direction?: 'IN' | 'OUT';
  @ApiPropertyOptional({ description: 'Nº do documento (REM-…, REC-…)' }) @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(60) document?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsUUID() userId?: string;
}
