import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsIn,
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
import { PaginationQueryDto } from '@/shared/application/dtos/pagination.dto';
import { PAYMENT_METHODS, PaymentMethod, SALE_STATUSES, SaleStatus } from '../domain/sale-policy';

const emptyToUndefined = ({ value }: { value: unknown }) => (value === '' || value === null ? undefined : value);
const csvList = ({ value }: { value: unknown }) => (typeof value === 'string' && value ? value.split(',') : undefined);

export class SaleLineInputDto {
  @ApiProperty() @IsUUID() productId: string;
  @ApiProperty({ description: 'Quantidade na unidade base (> 0)' }) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001) @Max(1e9) quantity: number;
  @ApiProperty({ description: 'Preço unitário (com ou sem IVA, conforme a UN)' }) @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(1e12) unitPrice: number;
  @ApiPropertyOptional({ description: 'Desconto em %' }) @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100) discountPct?: number;
}

export class CreateSaleDto {
  @ApiProperty() @IsUUID() stockPointId: string;
  @ApiPropertyOptional({ description: 'Por omissão "Consumidor final"' }) @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(150) customerName?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(30) customerNif?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(30) customerPhone?: string;
  @ApiProperty({ enum: PAYMENT_METHODS }) @IsIn(PAYMENT_METHODS) paymentMethod: PaymentMethod;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(1000) notes?: string;
  @ApiProperty({ type: [SaleLineInputDto] })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(300) @ValidateNested({ each: true }) @Type(() => SaleLineInputDto)
  lines: SaleLineInputDto[];
}

export class CancelSaleDto {
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(500) reason: string;
}

export class FiscalDocumentDto {
  @ApiPropertyOptional({ description: 'Número da fatura no programa certificado (vazio apaga)' })
  @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(60) fiscalDocumentNumber?: string;
}

export class SaleProductsQueryDto {
  @ApiProperty() @IsUUID() stockPointId: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MinLength(2) @MaxLength(100) search?: string;
  @ApiPropertyOptional({ description: 'IDs separados por vírgula' })
  @IsOptional() @Transform(csvList) @IsArray() @ArrayMaxSize(200) @IsUUID('all', { each: true }) productIds?: string[];
}

export class ListSalesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsUUID() businessUnitId?: string;
  @ApiPropertyOptional({ description: 'Contexto ativo' }) @IsOptional() @Transform(emptyToUndefined) @IsUUID() stockPointId?: string;
  @ApiPropertyOptional({ description: 'Filtro de ponto' }) @IsOptional() @Transform(emptyToUndefined) @IsUUID() pointId?: string;
  @ApiPropertyOptional({ enum: SALE_STATUSES }) @IsOptional() @Transform(emptyToUndefined) @IsIn(SALE_STATUSES) saleStatus?: SaleStatus;
  @ApiPropertyOptional({ enum: PAYMENT_METHODS }) @IsOptional() @Transform(emptyToUndefined) @IsIn(PAYMENT_METHODS) paymentMethod?: PaymentMethod;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsDateString() from?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsDateString() to?: string;
}
