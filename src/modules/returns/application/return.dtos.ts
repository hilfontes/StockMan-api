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
  SUPPLIER_RETURN_REASONS,
  SUPPLIER_RETURN_RESOLUTIONS,
  SUPPLIER_RETURN_TABS,
  SupplierReturnReason,
  SupplierReturnResolution,
  SupplierReturnTab,
  TRANSFER_RETURN_REASONS,
  TransferReturnReason,
} from '../domain/return-policy';

const emptyToUndefined = ({ value }: { value: unknown }) => (value === '' || value === null ? undefined : value);
const QTY = { maxDecimalPlaces: 3 } as const;

export class SupplierReturnLineInputDto {
  @ApiProperty() @IsUUID() productId: string;
  @ApiPropertyOptional({ description: 'Linha da receção original (passo 2)' })
  @IsOptional() @Transform(emptyToUndefined) @IsUUID() receiptLineId?: string;
  @ApiPropertyOptional({ description: 'Obrigatório para produtos com controlo de validade' })
  @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(60) lotNumber?: string;
  @ApiProperty({ description: 'Quantidade a devolver (unidade base)' }) @IsNumber(QTY) @Min(0.001) @Max(1e9) quantity: number;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(250) notes?: string;
}

export class SaveSupplierReturnDto {
  @ApiProperty() @IsUUID() stockPointId: string;
  @ApiProperty() @IsUUID() supplierId: string;
  @ApiPropertyOptional({ description: 'Receção de fornecedor original (opcional)' })
  @IsOptional() @Transform(emptyToUndefined) @IsUUID() receiptId?: string;
  @ApiProperty({ enum: SUPPLIER_RETURN_REASONS }) @IsIn(SUPPLIER_RETURN_REASONS) reason: SupplierReturnReason;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(1000) notes?: string;
  @ApiProperty({ type: [SupplierReturnLineInputDto] })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => SupplierReturnLineInputDto)
  lines: SupplierReturnLineInputDto[];
  @ApiPropertyOptional({ description: 'Guardar e submeter de seguida' }) @IsOptional() @IsBoolean() submit?: boolean;
}

export class ReturnReasonDto {
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(500) reason: string;
}

export class ApproveReturnDto {
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(500) comment?: string;
}

export class ResolveReturnDto {
  @ApiProperty({ enum: SUPPLIER_RETURN_RESOLUTIONS }) @IsIn(SUPPLIER_RETURN_RESOLUTIONS) resolution: SupplierReturnResolution;
  @ApiPropertyOptional({ description: 'Ex.: nº da nota de crédito' })
  @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(1000) note?: string;
}

export class ListSupplierReturnsQueryDto {
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @ApiPropertyOptional({ default: 25 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 25;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(100) search?: string;
  @ApiPropertyOptional({ enum: Object.keys(SUPPLIER_RETURN_TABS) })
  @IsOptional() @Transform(emptyToUndefined) @IsIn(Object.keys(SUPPLIER_RETURN_TABS)) tab?: SupplierReturnTab;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsUUID() supplierId?: string;
  @ApiPropertyOptional({ enum: SUPPLIER_RETURN_REASONS }) @IsOptional() @Transform(emptyToUndefined) @IsIn(SUPPLIER_RETURN_REASONS) reason?: SupplierReturnReason;
  @ApiPropertyOptional({ description: 'Filtro por ponto (dentro do âmbito)' }) @IsOptional() @Transform(emptyToUndefined) @IsUUID() pointId?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsDateString() from?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsDateString() to?: string;
  @ApiPropertyOptional({ description: 'Contexto ativo' }) @IsOptional() @Transform(emptyToUndefined) @IsUUID() businessUnitId?: string;
  @ApiPropertyOptional({ description: 'Contexto ativo' }) @IsOptional() @Transform(emptyToUndefined) @IsUUID() stockPointId?: string;
}

export class ReturnStockQueryDto {
  @ApiProperty() @IsUUID() stockPointId: string;
  @ApiPropertyOptional({ description: 'IDs separados por vírgula' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? (value ? value.split(',') : undefined) : value))
  @IsArray() @ArrayMaxSize(200) @IsUUID('all', { each: true })
  productIds?: string[];
}

export class TransferReturnLineDto {
  @ApiProperty() @IsUUID() productId: string;
  @ApiPropertyOptional({ description: 'Lote recebido (produtos com validade)' })
  @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(60) lotNumber?: string;
  @ApiProperty() @IsNumber(QTY) @Min(0.001) @Max(1e9) quantity: number;
}

export class CreateTransferReturnDto {
  @ApiProperty({ description: 'Remessa original (recebida)' }) @IsUUID() transferId: string;
  @ApiProperty({ enum: TRANSFER_RETURN_REASONS }) @IsIn(TRANSFER_RETURN_REASONS) reason: TransferReturnReason;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(1000) notes?: string;
  @ApiProperty({ type: [TransferReturnLineDto] })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => TransferReturnLineDto)
  lines: TransferReturnLineDto[];
}
