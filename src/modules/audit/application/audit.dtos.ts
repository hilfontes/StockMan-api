import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import type { AuditResult, AuditSeverity } from '@/shared/application/ports/audit-log.port';
import { AUDIT_CATEGORIES, AUDIT_SEVERITIES, AuditCategory } from '@/shared/infrastructure/audit/audit-catalog';

const emptyToUndefined = ({ value }: { value: unknown }) => (value === '' || value === null ? undefined : value);
const csvList = ({ value }: { value: unknown }) =>
  typeof value === 'string' && value
    ? value
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean)
    : Array.isArray(value)
      ? value
      : undefined;
const trimmed = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() || undefined : value);

/** Filtros da pesquisa avançada da auditoria (UC-A05 "Consulta e Exportação" 1). */
export class AuditFiltersDto {
  @ApiPropertyOptional({ description: 'Data inicial (AAAA-MM-DD, fuso da aplicação)' })
  @IsOptional() @Transform(emptyToUndefined) @Matches(/^\d{4}-\d{2}-\d{2}$/) from?: string;
  @ApiPropertyOptional({ description: 'Data final inclusive (AAAA-MM-DD, fuso da aplicação)' })
  @IsOptional() @Transform(emptyToUndefined) @Matches(/^\d{4}-\d{2}-\d{2}$/) to?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsUUID() userId?: string;
  @ApiPropertyOptional({ description: 'Nome ou email do utilizador' })
  @IsOptional() @Transform(trimmed) @IsString() @MaxLength(120) user?: string;
  @ApiPropertyOptional({ description: 'Códigos de ação separados por vírgula' })
  @IsOptional() @Transform(csvList) @IsArray() @ArrayMaxSize(50) @Matches(/^[A-Z0-9_]{2,80}$/, { each: true }) action?: string[];
  @ApiPropertyOptional({ enum: AUDIT_CATEGORIES, description: 'Categorias separadas por vírgula' })
  @IsOptional() @Transform(csvList) @IsArray() @IsIn(AUDIT_CATEGORIES, { each: true }) category?: AuditCategory[];
  @ApiPropertyOptional({ enum: ['SUCCESS', 'FAILED'] }) @IsOptional() @Transform(emptyToUndefined) @IsIn(['SUCCESS', 'FAILED']) result?: AuditResult;
  @ApiPropertyOptional({ enum: AUDIT_SEVERITIES, description: 'Criticidades separadas por vírgula' })
  @IsOptional() @Transform(csvList) @IsArray() @IsIn(AUDIT_SEVERITIES, { each: true }) severity?: AuditSeverity[];
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @Matches(/^[A-Za-z]{2,60}$/) entityType?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trimmed) @IsString() @MaxLength(100) entityId?: string;
  @ApiPropertyOptional({ description: 'IP (ou início do IP)' }) @IsOptional() @Transform(trimmed) @Matches(/^[0-9a-fA-F.:]{1,45}$/) ip?: string;
  @ApiPropertyOptional({ description: 'Pesquisa livre (ação, entidade, utilizador, IP, detalhes, valores antes/depois)' })
  @IsOptional() @Transform(trimmed) @IsString() @MaxLength(200) search?: string;
  @ApiPropertyOptional({ description: 'Restringir a uma UN (Super Admin / Consulta com todas as UN)' })
  @IsOptional() @Transform(emptyToUndefined) @IsUUID() businessUnitId?: string;
  @ApiPropertyOptional({ description: 'Plataforma: Organização (uuid) ou "PLATFORM" para eventos sem Organização' })
  @IsOptional() @Transform(emptyToUndefined) @Matches(/^(PLATFORM|[0-9a-fA-F-]{36})$/) organizationId?: string;
}

export class ListAuditQueryDto extends AuditFiltersDto {
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100_000) page = 1;
  @ApiPropertyOptional({ default: 25 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 25;
}

export class ExportAuditQueryDto extends AuditFiltersDto {
  @ApiPropertyOptional({ enum: ['CSV', 'PDF'], default: 'CSV' }) @IsOptional() @IsIn(['CSV', 'PDF']) format: 'CSV' | 'PDF' = 'CSV';
}

export class AuditStatsQueryDto {
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsUUID() businessUnitId?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @Matches(/^(PLATFORM|[0-9a-fA-F-]{36})$/) organizationId?: string;
}
