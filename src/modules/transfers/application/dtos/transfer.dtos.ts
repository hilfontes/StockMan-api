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
import { TRANSFER_TABS, TRANSFER_TYPES, TransferTab, TransferType } from '../../domain/transfer-policy';
import { DiscrepancyResolution, RESOLUTIONS_BY_TYPE } from '../../domain/transfer-stock-rules';

const emptyToUndefined = ({ value }: { value: unknown }) => (value === '' || value === null ? undefined : value);
const QTY = { maxDecimalPlaces: 3 } as const;
const ALL_RESOLUTIONS = [...new Set(Object.values(RESOLUTIONS_BY_TYPE).flat())] as DiscrepancyResolution[];

// ─── Criar / editar (UC-T02) ─────────────────────────────────────────────────

export class TransferLineInputDto {
  @ApiProperty() @IsUUID() productId: string;
  @ApiProperty({ description: 'Quantidade na unidade base' }) @IsNumber(QTY) @Min(0.001) @Max(1e9) quantity: number;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(60) lotNumber?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(250) notes?: string;
}

export class SaveTransferDto {
  @ApiProperty() @IsUUID() originStockPointId: string;
  @ApiProperty() @IsUUID() destinationStockPointId: string;
  @ApiPropertyOptional({ enum: ['REPLENISHMENT'], description: 'Interna / Entre Unidades é automático' })
  @IsOptional() @Transform(emptyToUndefined) @IsIn(TRANSFER_TYPES) type?: TransferType;
  @ApiPropertyOptional({ enum: ['NORMAL', 'URGENT'] }) @IsOptional() @IsIn(['NORMAL', 'URGENT']) priority?: 'NORMAL' | 'URGENT';
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsDateString() expectedShipDate?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsDateString() expectedArrivalDate?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(1000) notes?: string;
  @ApiProperty({ type: [TransferLineInputDto] })
  @IsArray() @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => TransferLineInputDto)
  lines: TransferLineInputDto[];
  @ApiPropertyOptional({ description: 'true = guardar e submeter' }) @IsOptional() @IsBoolean() submit?: boolean;
}

// ─── Aprovar / rejeitar (UC-T03) ─────────────────────────────────────────────

export class ApproveLineDto {
  @ApiProperty() @IsUUID() lineId: string;
  @ApiProperty({ description: '0 exclui a linha' }) @IsNumber(QTY) @Min(0) approvedQty: number;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(250) note?: string;
}

export class ApproveTransferDto {
  @ApiPropertyOptional({ type: [ApproveLineDto], description: 'Omitir = aprovar as quantidades pedidas' })
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => ApproveLineDto)
  lines?: ApproveLineDto[];
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(500) comment?: string;
}

export class BulkApproveDto {
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMaxSize(100) @IsUUID('all', { each: true }) ids: string[];
}

export class ReasonDto {
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(500) reason: string;
}

// ─── Expedir (UC-T04) ────────────────────────────────────────────────────────

export class ShipLotDto {
  @ApiProperty() @IsString() @MaxLength(60) lotNumber: string;
  @ApiProperty() @IsNumber(QTY) @Min(0) quantity: number;
}

export class ShipLineDto {
  @ApiProperty() @IsUUID() lineId: string;
  @ApiProperty() @IsNumber(QTY) @Min(0) shippedQty: number;
  @ApiPropertyOptional({ description: 'Obrigatório se a quantidade for inferior à aprovada' })
  @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(250) reason?: string;
  @ApiPropertyOptional({ type: [ShipLotDto], description: 'Omitir = FEFO automático' })
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => ShipLotDto)
  lots?: ShipLotDto[];
}

export class ShipTransferDto {
  @ApiProperty({ type: [ShipLineDto] }) @IsArray() @ValidateNested({ each: true }) @Type(() => ShipLineDto) lines: ShipLineDto[];
  @ApiPropertyOptional({ enum: ['CANCEL', 'NEW_TRANSFER'], default: 'CANCEL' })
  @IsOptional() @IsIn(['CANCEL', 'NEW_TRANSFER']) remainder?: 'CANCEL' | 'NEW_TRANSFER';
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000) volumes?: number;
  @ApiPropertyOptional({ enum: ['OWN_VEHICLE', 'CARRIER', 'HAND_DELIVERY'] })
  @IsOptional() @Transform(emptyToUndefined) @IsIn(['OWN_VEHICLE', 'CARRIER', 'HAND_DELIVERY'])
  transportMode?: 'OWN_VEHICLE' | 'CARRIER' | 'HAND_DELIVERY';
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(120) carrierName?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(20) vehiclePlate?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(120) driverName?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsDateString() shippedAt?: string;
}

// ─── Receber (UC-T05) ────────────────────────────────────────────────────────

export class ReceiveLineDto {
  @ApiProperty() @IsUUID() lineId: string;
  @ApiPropertyOptional({ description: 'Lote expedido (omitir em produtos sem lote)' })
  @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(60) lotNumber?: string;
  @ApiProperty() @IsNumber(QTY) @Min(0) receivedQty: number;
  @ApiPropertyOptional() @IsOptional() @IsNumber(QTY) @Min(0) damagedQty?: number;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(250) notes?: string;
}

export class UnexpectedLineDto {
  @ApiProperty() @IsUUID() productId: string;
  @ApiProperty() @IsNumber(QTY) @Min(0) receivedQty: number;
  @ApiPropertyOptional() @IsOptional() @IsNumber(QTY) @Min(0) damagedQty?: number;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(60) lotNumber?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsDateString() expiryDate?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(250) notes?: string;
}

export class ReceiveTransferDto {
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100000) receivedVolumes?: number;
  @ApiProperty({ type: [ReceiveLineDto] }) @IsArray() @ValidateNested({ each: true }) @Type(() => ReceiveLineDto) lines: ReceiveLineDto[];
  @ApiPropertyOptional({ type: [UnexpectedLineDto], description: 'A3 — produtos não previstos' })
  @IsOptional() @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => UnexpectedLineDto)
  unexpected?: UnexpectedLineDto[];
  @ApiProperty({ description: 'false = Guardar Conferência (A1); true = Confirmar Receção' }) @IsBoolean() confirm: boolean;
}

// ─── Divergências (UC-T06) ───────────────────────────────────────────────────

export class ResolveDiscrepancyDto {
  @ApiProperty({ enum: ALL_RESOLUTIONS }) @IsIn(ALL_RESOLUTIONS) resolution: DiscrepancyResolution;
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(500) comment: string;
  @ApiPropertyOptional({ enum: ['ORIGIN', 'CARRIER', 'DESTINATION'], description: 'Obrigatório em perdas em trânsito' })
  @IsOptional() @Transform(emptyToUndefined) @IsIn(['ORIGIN', 'CARRIER', 'DESTINATION'])
  responsible?: 'ORIGIN' | 'CARRIER' | 'DESTINATION';
}

// ─── Consulta (UC-T01) ───────────────────────────────────────────────────────

export const TRANSFER_KPIS = ['TO_APPROVE', 'TO_SHIP', 'IN_TRANSIT', 'OVERDUE', 'TO_RECEIVE', 'DISCREPANCIES'] as const;
export type TransferKpi = (typeof TRANSFER_KPIS)[number];

export class ListTransfersQueryDto {
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @ApiPropertyOptional({ default: 25 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 25;
  @ApiPropertyOptional({ description: 'Nº da remessa, produto (nome/SKU)' })
  @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(100) search?: string;
  @ApiPropertyOptional({ enum: Object.keys(TRANSFER_TABS) }) @IsOptional() @IsIn(Object.keys(TRANSFER_TABS)) tab?: TransferTab;
  @ApiPropertyOptional({ enum: TRANSFER_KPIS }) @IsOptional() @IsIn(TRANSFER_KPIS) kpi?: TransferKpi;
  @ApiPropertyOptional({ enum: ['ALL', 'SENT', 'RECEIVED'] }) @IsOptional() @IsIn(['ALL', 'SENT', 'RECEIVED']) direction?: 'ALL' | 'SENT' | 'RECEIVED';
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsDateString() from?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsDateString() to?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsUUID() originStockPointId?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsUUID() destinationStockPointId?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsUUID() destinationBusinessUnitId?: string;
  @ApiPropertyOptional({ enum: TRANSFER_TYPES }) @IsOptional() @Transform(emptyToUndefined) @IsIn(TRANSFER_TYPES) type?: TransferType;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsUUID() createdById?: string;
  @ApiPropertyOptional({ description: 'Contexto ativo' }) @IsOptional() @Transform(emptyToUndefined) @IsUUID() businessUnitId?: string;
  @ApiPropertyOptional({ description: 'Contexto ativo' }) @IsOptional() @Transform(emptyToUndefined) @IsUUID() stockPointId?: string;
}

export class TransferProductsQueryDto {
  @ApiProperty() @IsUUID() originStockPointId: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsUUID() destinationStockPointId?: string;
  @ApiPropertyOptional({ description: 'Nome, SKU ou código de barras' }) @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(100) search?: string;
  @ApiPropertyOptional({ description: 'IDs separados por vírgula (pré-preenchimento — A1)' })
  @IsOptional() @Transform(({ value }: { value: unknown }) => (typeof value === 'string' && value ? value.split(',') : undefined))
  @IsArray() @ArrayMaxSize(200) @IsUUID('all', { each: true })
  productIds?: string[];
}
