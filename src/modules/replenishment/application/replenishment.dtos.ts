import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { ALERT_LEVELS, ALERT_STATUSES, AlertLevel, OpenAlertStatus } from '../domain/replenishment-rules';

const emptyToUndefined = ({ value }: { value: unknown }) => (value === '' || value === null ? undefined : value);

/** UC-S11 — filtros da lista de alertas de reposição. */
export class ListAlertsQueryDto {
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @ApiPropertyOptional({ default: 25 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 25;
  @ApiPropertyOptional({ description: 'Produto (nome, SKU, código de barras) ou ponto' })
  @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(100) search?: string;
  @ApiPropertyOptional({ enum: ALERT_STATUSES }) @IsOptional() @Transform(emptyToUndefined) @IsIn(ALERT_STATUSES) status?: OpenAlertStatus;
  @ApiPropertyOptional({ enum: ALERT_LEVELS }) @IsOptional() @Transform(emptyToUndefined) @IsIn(ALERT_LEVELS) level?: AlertLevel;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsUUID() categoryId?: string;
  @ApiPropertyOptional({ description: 'Contexto ativo / filtro por UN' }) @IsOptional() @Transform(emptyToUndefined) @IsUUID() businessUnitId?: string;
  @ApiPropertyOptional({ description: 'Contexto ativo / filtro por ponto' }) @IsOptional() @Transform(emptyToUndefined) @IsUUID() stockPointId?: string;
}
