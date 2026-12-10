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
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  ADJUSTMENT_DIRECTIONS,
  ADJUSTMENT_REASONS,
  ADJUSTMENT_TABS,
  AdjustmentDirection,
  AdjustmentReason,
  AdjustmentTab,
} from '../domain/adjustment-policy';

const emptyToUndefined = ({ value }: { value: unknown }) => (value === '' || value === null ? undefined : value);
const csvList = ({ value }: { value: unknown }) => (typeof value === 'string' && value ? value.split(',') : undefined);
const QTY = { maxDecimalPlaces: 3 } as const;

export class AdjustmentLineInputDto {
  @ApiProperty() @IsUUID() productId: string;
  @ApiProperty({ description: 'Quantidade na unidade base (> 0)' }) @IsNumber(QTY) @Min(0.001) @Max(1e9) quantity: number;
  @ApiPropertyOptional({ description: 'Obrigatório para produtos com controlo de validade' })
  @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(60) lotNumber?: string;
  @ApiPropertyOptional({ description: 'Entradas em lote novo' }) @IsOptional() @Transform(emptyToUndefined) @IsDateString() expiryDate?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(250) notes?: string;
}

export class SaveAdjustmentDto {
  @ApiProperty() @IsUUID() stockPointId: string;
  @ApiProperty({ enum: ADJUSTMENT_DIRECTIONS }) @IsIn(ADJUSTMENT_DIRECTIONS) direction: AdjustmentDirection;
  @ApiProperty({ enum: ADJUSTMENT_REASONS }) @IsIn(ADJUSTMENT_REASONS) reason: AdjustmentReason;
  @ApiPropertyOptional({ description: 'Obrigatória quando o motivo é "Outro"' })
  @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(250) reasonDescription?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(1000) notes?: string;
  @ApiProperty({ type: [AdjustmentLineInputDto] })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => AdjustmentLineInputDto)
  lines: AdjustmentLineInputDto[];
  @ApiPropertyOptional({ description: 'true = guardar e submeter' }) @IsOptional() @IsBoolean() submit?: boolean;
}

export class AdjustmentReasonDto {
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(500) reason: string;
}

export class ListAdjustmentsQueryDto {
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @ApiPropertyOptional({ default: 25 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 25;
  @ApiPropertyOptional({ description: 'Nº do ajuste ou produto' }) @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(100) search?: string;
  @ApiPropertyOptional({ enum: Object.keys(ADJUSTMENT_TABS) }) @IsOptional() @IsIn(Object.keys(ADJUSTMENT_TABS)) tab?: AdjustmentTab;
  @ApiPropertyOptional({ enum: ADJUSTMENT_DIRECTIONS }) @IsOptional() @Transform(emptyToUndefined) @IsIn(ADJUSTMENT_DIRECTIONS) direction?: AdjustmentDirection;
  @ApiPropertyOptional({ enum: ADJUSTMENT_REASONS }) @IsOptional() @Transform(emptyToUndefined) @IsIn(ADJUSTMENT_REASONS) reason?: AdjustmentReason;
  @ApiPropertyOptional({ description: 'Filtro por ponto de stock' }) @IsOptional() @Transform(emptyToUndefined) @IsUUID() pointId?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsDateString() from?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsDateString() to?: string;
  @ApiPropertyOptional({ description: 'Contexto ativo' }) @IsOptional() @Transform(emptyToUndefined) @IsUUID() businessUnitId?: string;
  @ApiPropertyOptional({ description: 'Contexto ativo' }) @IsOptional() @Transform(emptyToUndefined) @IsUUID() stockPointId?: string;
}

export class AdjustmentProductsQueryDto {
  @ApiProperty() @IsUUID() stockPointId: string;
  @ApiPropertyOptional({ description: 'Nome, SKU ou código de barras' }) @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(100) search?: string;
  @ApiPropertyOptional({ description: 'IDs de produto separados por vírgula (pré-preenchimento)' })
  @IsOptional() @Transform(csvList) @IsArray() @ArrayMaxSize(200) @IsUUID('all', { each: true })
  productIds?: string[];
  @ApiPropertyOptional({ description: 'UC-S09 A3 — IDs de lotes (stock_lots) separados por vírgula' })
  @IsOptional() @Transform(csvList) @IsArray() @ArrayMaxSize(200) @IsUUID('all', { each: true })
  lotIds?: string[];
}
