import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { EXPIRY_SORTS, EXPIRY_STATUSES, ExpirySort, ExpiryStatusFilter } from '../domain/expiry-policy';

const emptyToUndefined = ({ value }: { value: unknown }) => (value === '' || value === null ? undefined : value);
// Lê o valor original (a conversão implícita transformaria "false" em true).
const toBoolean = ({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
  const raw = obj[key];
  return raw === 'true' || raw === true ? true : raw === 'false' || raw === false ? false : undefined;
};

export class ListExpiryLotsQueryDto {
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @ApiPropertyOptional({ default: 25 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 25;
  @ApiPropertyOptional({ enum: EXPIRY_STATUSES, default: 'ALL' }) @IsOptional() @Transform(emptyToUndefined) @IsIn(EXPIRY_STATUSES) status?: ExpiryStatusFilter;
  @ApiPropertyOptional({ description: 'Com status=EXPIRING: janela em dias (por omissão, os dias de alerta de cada produto)' })
  @IsOptional() @Transform(emptyToUndefined) @Type(() => Number) @IsInt() @Min(0) @Max(3650) days?: number;
  @ApiPropertyOptional({ description: 'Produto (nome, SKU) ou lote' }) @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(100) search?: string;
  @ApiPropertyOptional({ description: 'Categoria (inclui subcategorias)' }) @IsOptional() @Transform(emptyToUndefined) @IsUUID() categoryId?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(toBoolean) @IsBoolean() onPromotion?: boolean;
  @ApiPropertyOptional({ description: 'Filtro por ponto de stock' }) @IsOptional() @Transform(emptyToUndefined) @IsUUID() pointId?: string;
  @ApiPropertyOptional({ enum: EXPIRY_SORTS, default: 'expiry' }) @IsOptional() @Transform(emptyToUndefined) @IsIn(EXPIRY_SORTS) sort?: ExpirySort;
  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'asc' }) @IsOptional() @Transform(emptyToUndefined) @IsIn(['asc', 'desc']) order?: 'asc' | 'desc';
  @ApiPropertyOptional({ description: 'Contexto ativo' }) @IsOptional() @Transform(emptyToUndefined) @IsUUID() businessUnitId?: string;
  @ApiPropertyOptional({ description: 'Contexto ativo' }) @IsOptional() @Transform(emptyToUndefined) @IsUUID() stockPointId?: string;
}

export class SetPromotionDto {
  @ApiProperty() @IsBoolean() onPromotion: boolean;
}
