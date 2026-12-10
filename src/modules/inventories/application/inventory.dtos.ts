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
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { INVENTORY_TABS, INVENTORY_TYPES, InventoryTab, InventoryType, UNCOUNTED_POLICIES, UncountedPolicy } from '../domain/inventory-policy';

const emptyToUndefined = ({ value }: { value: unknown }) => (value === '' || value === null ? undefined : value);
const csvToArray = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.split(',').map((s) => s.trim()).filter(Boolean) : value;
const QTY = { maxDecimalPlaces: 3 } as const;

/** UC-S08 2 — abrir (ou editar) inventário em rascunho. */
export class SaveInventoryDto {
  @ApiProperty() @IsUUID() stockPointId: string;
  @ApiProperty({ enum: INVENTORY_TYPES }) @IsIn(INVENTORY_TYPES) type: InventoryType;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsDateString() plannedDate?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(500) description?: string;
  @ApiPropertyOptional({ default: true, description: '2.4 — contagem às cegas' }) @IsOptional() @IsBoolean() blindCount?: boolean;
  @ApiPropertyOptional({ description: '2.5 — bloquear movimentos (por omissão: Sim no inventário Total)' })
  @IsOptional() @IsBoolean() blockMovements?: boolean;
  @ApiPropertyOptional({ type: [String], description: 'Tipo CATEGORY — inclui subcategorias' })
  @IsOptional() @IsArray() @ArrayMaxSize(200) @IsUUID('all', { each: true }) categoryIds?: string[];
  @ApiPropertyOptional({ type: [String], description: 'Tipo LIST' })
  @IsOptional() @IsArray() @ArrayMaxSize(2000) @IsUUID('all', { each: true }) productIds?: string[];
  @ApiPropertyOptional({ description: 'Tipo CYCLIC — N produtos' }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(2000) cyclicCount?: number;
  @ApiPropertyOptional({ type: [String], description: '2.6 — contadores atribuídos' })
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsUUID('all', { each: true }) counterIds?: string[];
}

export class CountLineDto {
  @ApiProperty() @IsUUID() lineId: string;
  @ApiProperty({ nullable: true, description: 'null limpa a contagem' })
  @ValidateIf((_, v) => v !== null) @IsNumber(QTY) @Min(0) @Max(1e9) countedQty: number | null;
}

export class SaveCountsDto {
  @ApiProperty({ type: [CountLineDto] })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(5000) @ValidateNested({ each: true }) @Type(() => CountLineDto)
  lines: CountLineDto[];
}

/** Passo 5.3 — produto encontrado não previsto. */
export class AddLineDto {
  @ApiProperty() @IsUUID() productId: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(60) lotNumber?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsDateString() expiryDate?: string;
  @ApiPropertyOptional() @IsOptional() @IsNumber(QTY) @Min(0) @Max(1e9) countedQty?: number;
}

export class CloseCountDto {
  @ApiPropertyOptional({ enum: UNCOUNTED_POLICIES, default: 'KEEP_SYSTEM' })
  @IsOptional() @IsIn(UNCOUNTED_POLICIES) uncountedPolicy?: UncountedPolicy;
}

export class RecountDto {
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(5000) @IsUUID('all', { each: true }) lineIds: string[];
}

export class LineReasonDto {
  @ApiProperty() @IsUUID() lineId: string;
  @ApiProperty() @IsString() @MaxLength(250) reason: string;
}

export class RegularizeDto {
  @ApiPropertyOptional({ type: [LineReasonDto], description: 'Passo 9 — motivo das diferenças' })
  @IsOptional() @IsArray() @ArrayMaxSize(5000) @ValidateNested({ each: true }) @Type(() => LineReasonDto)
  reasons?: LineReasonDto[];
}

export class CommentDto {
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(500) comment: string;
}

export class InventoryReasonDto {
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(500) reason: string;
}

export class ListInventoriesQueryDto {
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @ApiPropertyOptional({ default: 25 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 25;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(100) search?: string;
  @ApiPropertyOptional({ enum: Object.keys(INVENTORY_TABS) }) @IsOptional() @IsIn(Object.keys(INVENTORY_TABS)) tab?: InventoryTab;
  @ApiPropertyOptional({ enum: INVENTORY_TYPES }) @IsOptional() @Transform(emptyToUndefined) @IsIn(INVENTORY_TYPES) type?: InventoryType;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsDateString() from?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsDateString() to?: string;
  @ApiPropertyOptional({ description: 'Contexto ativo' }) @IsOptional() @Transform(emptyToUndefined) @IsUUID() businessUnitId?: string;
  @ApiPropertyOptional({ description: 'Contexto ativo ou filtro de ponto' }) @IsOptional() @Transform(emptyToUndefined) @IsUUID() stockPointId?: string;
}

export class CountersQueryDto {
  @ApiProperty() @IsUUID() stockPointId: string;
}

export class InventoryProductsQueryDto {
  @ApiProperty({ type: [String], description: 'Ids separados por vírgula' })
  @Transform(csvToArray) @IsArray() @ArrayMaxSize(500) @IsUUID('all', { each: true }) ids: string[];
}
