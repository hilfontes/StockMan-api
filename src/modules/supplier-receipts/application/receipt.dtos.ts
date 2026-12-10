import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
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
  ValidateNested,
} from 'class-validator';
import { RECEIPT_TABS, ReceiptTab, SUPPLIER_DOCUMENT_TYPES, SupplierDocumentType } from '../domain/receipt-policy';

const emptyToUndefined = ({ value }: { value: unknown }) => (value === '' || value === null ? undefined : value);
const QTY = { maxDecimalPlaces: 3 } as const;

export class ReceiptLineInputDto {
  @ApiProperty() @IsUUID() productId: string;
  @ApiPropertyOptional({ description: 'Quantidade encomendada (receção prevista)' })
  @IsOptional() @IsNumber(QTY) @Min(0) @Max(1e9) expectedQty?: number;
  @ApiProperty({ description: 'Quantidade recebida conforme (unidade base)' }) @IsNumber(QTY) @Min(0) @Max(1e9) quantity: number;
  @ApiPropertyOptional({ description: 'A3 — quantidade danificada/rejeitada' }) @IsOptional() @IsNumber(QTY) @Min(0) rejectedQty?: number;
  @ApiProperty() @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) unitCost: number;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(60) lotNumber?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsDateString() expiryDate?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(250) notes?: string;
}

export class SaveReceiptDto {
  @ApiProperty() @IsUUID() stockPointId: string;
  @ApiProperty() @IsUUID() supplierId: string;
  @ApiPropertyOptional({ enum: SUPPLIER_DOCUMENT_TYPES })
  @IsOptional() @Transform(emptyToUndefined) @IsIn(SUPPLIER_DOCUMENT_TYPES) documentType?: SupplierDocumentType;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(60) documentNumber?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsDateString() documentDate?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsDateString() expectedDate?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsDateString() receivedDate?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(60) orderNumber?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() updateCostPrice?: boolean;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(1000) notes?: string;
  @ApiPropertyOptional({ description: 'A1 — registar como receção prevista' }) @IsOptional() @IsBoolean() expected?: boolean;
  @ApiProperty({ type: [ReceiptLineInputDto] })
  @IsArray() @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => ReceiptLineInputDto)
  lines: ReceiptLineInputDto[];
  @ApiPropertyOptional({ description: 'Guardar e confirmar de seguida' }) @IsOptional() @IsBoolean() confirm?: boolean;
  @ApiPropertyOptional({ description: 'A1.3 — manter o saldo não recebido numa nova receção prevista' })
  @IsOptional() @IsBoolean() keepRemainderOpen?: boolean;
}

export class ConfirmReceiptDto {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() keepRemainderOpen?: boolean;
}

export class ListReceiptsQueryDto {
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @ApiPropertyOptional({ default: 25 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 25;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(100) search?: string;
  @ApiPropertyOptional({ enum: Object.keys(RECEIPT_TABS) }) @IsOptional() @IsIn(Object.keys(RECEIPT_TABS)) tab?: ReceiptTab;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsUUID() supplierId?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsDateString() from?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsDateString() to?: string;
  @ApiPropertyOptional({ description: 'Contexto ativo' }) @IsOptional() @Transform(emptyToUndefined) @IsUUID() businessUnitId?: string;
  @ApiPropertyOptional({ description: 'Contexto ativo' }) @IsOptional() @Transform(emptyToUndefined) @IsUUID() stockPointId?: string;
}
