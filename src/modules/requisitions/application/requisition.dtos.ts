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
  MinLength,
  ValidateNested,
} from 'class-validator';
import { REQUISITION_STATUSES, REQUISITION_TABS, RequisitionStatus, RequisitionTab } from '../domain/requisition-policy';
import { RequisitionKpi } from '../domain/requisition-repository.interface';

const emptyToUndefined = ({ value }: { value: unknown }) => (value === '' || value === null ? undefined : value);
const QTY = { maxDecimalPlaces: 3 } as const;
const PRIORITIES = ['NORMAL', 'URGENT'] as const;
export const REQUISITION_KPIS = ['TO_FULFIL', 'AWAITING', 'DRAFTS', 'URGENT'] as const satisfies readonly RequisitionKpi[];

// ─── Criar / editar (passos 1–4) ─────────────────────────────────────────────

export class RequisitionLineInputDto {
  @ApiProperty() @IsUUID() productId: string;
  @ApiProperty({ description: 'Quantidade pedida (unidade base)' }) @IsNumber(QTY) @Min(0.001) @Max(1e9) quantity: number;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(250) notes?: string;
}

export class SaveRequisitionDto {
  @ApiProperty({ description: 'Ponto requisitante (destino)' }) @IsUUID() requestingStockPointId: string;
  @ApiProperty({ description: 'Ponto fornecedor (origem)' }) @IsUUID() supplyingStockPointId: string;
  @ApiPropertyOptional({ enum: PRIORITIES }) @IsOptional() @IsIn(PRIORITIES) priority?: 'NORMAL' | 'URGENT';
  @ApiPropertyOptional({ description: 'Data pretendida' }) @IsOptional() @Transform(emptyToUndefined) @IsDateString() neededBy?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(1000) justification?: string;
  @ApiProperty({ type: [RequisitionLineInputDto] })
  @IsArray() @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => RequisitionLineInputDto)
  lines: RequisitionLineInputDto[];
  @ApiPropertyOptional({ description: 'true = guardar e submeter' }) @IsOptional() @IsBoolean() submit?: boolean;
}

// ─── Atender (passos 5–7, A3) ────────────────────────────────────────────────

export class FulfilLineDto {
  @ApiProperty() @IsUUID() lineId: string;
  @ApiProperty({ description: '0 = não atender esta linha agora' }) @IsNumber(QTY) @Min(0) @Max(1e9) quantity: number;
}

export class FulfilRequisitionDto {
  @ApiProperty({ type: [FulfilLineDto] }) @IsArray() @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => FulfilLineDto) lines: FulfilLineDto[];
  @ApiPropertyOptional({ description: 'A3 — manter o saldo não atendido em aberto', default: true })
  @IsOptional() @IsBoolean() keepBalanceOpen?: boolean;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(500) comment?: string;
}

export class RequisitionReasonDto {
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(500) reason: string;
}

export class CloseBalanceDto {
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(500) comment?: string;
}

export class RedirectRequisitionDto {
  @ApiProperty({ description: 'Novo ponto fornecedor' }) @IsUUID() supplyingStockPointId: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(500) comment?: string;
}

export class DuplicateRequisitionDto {
  @ApiPropertyOptional({ description: 'A1 — outro ponto fornecedor (omitir = o mesmo)' })
  @IsOptional() @Transform(emptyToUndefined) @IsUUID() supplyingStockPointId?: string;
}

// ─── Consulta ────────────────────────────────────────────────────────────────

export class ListRequisitionsQueryDto {
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @ApiPropertyOptional({ default: 25 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 25;
  @ApiPropertyOptional({ enum: REQUISITION_TABS, default: 'ALL' }) @IsOptional() @IsIn(REQUISITION_TABS) tab?: RequisitionTab;
  @ApiPropertyOptional({ enum: REQUISITION_STATUSES }) @IsOptional() @Transform(emptyToUndefined) @IsIn(REQUISITION_STATUSES) status?: RequisitionStatus;
  @ApiPropertyOptional({ enum: REQUISITION_KPIS }) @IsOptional() @Transform(emptyToUndefined) @IsIn(REQUISITION_KPIS) kpi?: RequisitionKpi;
  @ApiPropertyOptional({ enum: PRIORITIES }) @IsOptional() @Transform(emptyToUndefined) @IsIn(PRIORITIES) priority?: 'NORMAL' | 'URGENT';
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsUUID() requestingStockPointId?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsUUID() supplyingStockPointId?: string;
  @ApiPropertyOptional({ description: 'Nº, justificação ou produto' }) @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(100) search?: string;
  @ApiPropertyOptional({ description: 'Contexto ativo' }) @IsOptional() @Transform(emptyToUndefined) @IsUUID() businessUnitId?: string;
  @ApiPropertyOptional({ description: 'Contexto ativo' }) @IsOptional() @Transform(emptyToUndefined) @IsUUID() stockPointId?: string;
}

export class RequisitionCountsQueryDto {
  @ApiPropertyOptional({ description: 'Contexto ativo' }) @IsOptional() @Transform(emptyToUndefined) @IsUUID() businessUnitId?: string;
  @ApiPropertyOptional({ description: 'Contexto ativo' }) @IsOptional() @Transform(emptyToUndefined) @IsUUID() stockPointId?: string;
}

export class RequisitionProductsQueryDto {
  @ApiProperty() @IsUUID() supplyingStockPointId: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsUUID() requestingStockPointId?: string;
  @ApiPropertyOptional({ description: 'Nome, SKU ou código de barras' }) @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(100) search?: string;
  @ApiPropertyOptional({ description: 'IDs separados por vírgula (pré-preenchimento)' })
  @IsOptional() @Transform(({ value }: { value: unknown }) => (typeof value === 'string' && value ? value.split(',') : undefined))
  @IsArray() @ArrayMaxSize(200) @IsUUID('all', { each: true })
  productIds?: string[];
}
