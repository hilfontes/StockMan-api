import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const REPORT_FORMATS = ['PDF', 'XLSX', 'CSV'] as const;
export type ReportFormatValue = (typeof REPORT_FORMATS)[number];
export const REPORT_FREQUENCIES = ['DAILY', 'WEEKLY', 'MONTHLY'] as const;

/** Filtros comuns (UC-S12 3). A validação fina (período, agrupamento, parâmetros) é feita pela definição. */
export class ReportFiltersDto {
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(500) @IsUUID('all', { each: true }) businessUnitIds?: string[];
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(500) @IsUUID('all', { each: true }) stockPointIds?: string[];
  @ApiPropertyOptional({ example: '2026-11-01' }) @IsOptional() @Matches(DAY, { message: 'Data inicial inválida (AAAA-MM-DD)' }) from?: string;
  @ApiPropertyOptional({ example: '2026-11-30' }) @IsOptional() @Matches(DAY, { message: 'Data final inválida (AAAA-MM-DD)' }) to?: string;
  @ApiPropertyOptional({ example: '2026-11-30' }) @IsOptional() @Matches(DAY, { message: 'Data inválida (AAAA-MM-DD)' }) date?: string;
  @ApiPropertyOptional({ description: 'Últimos N dias (período relativo)' }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1098) periodDays?: number;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(500) @IsUUID('all', { each: true }) categoryIds?: string[];
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(500) @IsUUID('all', { each: true }) productIds?: string[];
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(500) @IsUUID('all', { each: true }) supplierIds?: string[];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(40) groupBy?: string;
  @ApiPropertyOptional({ type: Object }) @IsOptional() @IsObject() params?: Record<string, number | boolean | string>;
}

export class ExportReportQueryDto {
  @ApiProperty({ enum: REPORT_FORMATS }) @IsIn(REPORT_FORMATS, { message: 'Formato inválido (PDF, XLSX ou CSV)' }) format!: ReportFormatValue;
}

export class ListViewsQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) reportKey?: string;
}

export class SaveViewDto {
  @ApiProperty() @IsString() @MaxLength(80) reportKey!: string;
  @ApiProperty() @IsString() @MinLength(2, { message: 'Indique um nome com pelo menos 2 caracteres' }) @MaxLength(80) name!: string;
  @ApiProperty({ type: ReportFiltersDto }) @ValidateNested() @Type(() => ReportFiltersDto) filters!: ReportFiltersDto;
  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean() shared?: boolean;
}

export class SaveScheduleDto {
  @ApiProperty() @IsString() @MaxLength(80) reportKey!: string;
  @ApiProperty() @IsString() @MinLength(2, { message: 'Indique um nome com pelo menos 2 caracteres' }) @MaxLength(120) name!: string;
  @ApiProperty({ type: ReportFiltersDto }) @ValidateNested() @Type(() => ReportFiltersDto) filters!: ReportFiltersDto;
  @ApiProperty({ enum: REPORT_FORMATS }) @IsIn(REPORT_FORMATS, { message: 'Formato inválido' }) format!: ReportFormatValue;
  @ApiProperty({ enum: REPORT_FREQUENCIES }) @IsIn(REPORT_FREQUENCIES, { message: 'Periodicidade inválida' }) frequency!: (typeof REPORT_FREQUENCIES)[number];
  @ApiPropertyOptional({ description: '1 = segunda … 7 = domingo' }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(7) dayOfWeek?: number;
  @ApiPropertyOptional({ description: '1–28' }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(28) dayOfMonth?: number;
  @ApiProperty({ description: 'Hora local 0–23' }) @Type(() => Number) @IsInt() @Min(0) @Max(23) hour!: number;
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(1, { message: 'Escolha pelo menos um destinatário' })
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  recipientIds!: string[];
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() active?: boolean;
}

export class ScheduleStatusDto {
  @ApiProperty() @IsBoolean() active!: boolean;
}
