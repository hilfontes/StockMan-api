import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsEmail, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Length, Max, MaxLength, Min, MinLength } from 'class-validator';

export class UpdateBusinessUnitDto {
  @ApiPropertyOptional({ description: 'Só editável sem documentos emitidos' }) @IsOptional() @IsString() @Length(2, 10) code?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(2) @MaxLength(150) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) nif?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(250) address?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) province?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) municipality?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @ApiPropertyOptional() @IsOptional() @IsEmail() email?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() managerUserId?: string;
  @ApiPropertyOptional({ default: 'AOA' }) @IsOptional() @IsString() @Length(3, 3) currency?: string;
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() requiresInternalTransferApproval?: boolean;
  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean() blindReceiving?: boolean;
  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean() allowSelfApproval?: boolean;
  @ApiPropertyOptional({ default: false, description: 'UC-T09 2.2 — gestores de outros pontos veem a quantidade em stock dos pontos desta UN nas requisições' })
  @IsOptional() @IsBoolean() requisitionStockVisible?: boolean;
  @ApiPropertyOptional({ default: false, description: 'UC-T09 2.2 — o mesmo para os Operadores de outros pontos' })
  @IsOptional() @IsBoolean() requisitionStockVisibleToOperators?: boolean;
  @ApiPropertyOptional({ default: 10 }) @IsOptional() @IsInt() @Min(0) @Max(1000) costVarianceAlertPct?: number;
  @ApiPropertyOptional({ default: 30 }) @IsOptional() @IsInt() @Min(0) @Max(3650) minShelfLifeDays?: number;
  @ApiPropertyOptional({ default: 3 }) @IsOptional() @IsInt() @Min(1) @Max(365) transitAlertDays?: number;
  @ApiPropertyOptional({ default: 0, description: 'UC-S09 6 — ajustes de valor inferior são aplicados sem aprovação' })
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) adjustmentAutoApproveLimit?: number;
  @ApiPropertyOptional({ default: 100000, description: 'UC-S08 10 — regularização acima deste valor exige aprovação do Admin da UN' })
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) inventoryApprovalLimit?: number;
  @ApiPropertyOptional({ default: 5, description: 'UC-S08 7 — tolerância (%) para destacar diferenças de inventário' })
  @IsOptional() @IsInt() @Min(0) @Max(100) inventoryTolerancePct?: number;
  @ApiPropertyOptional({ default: 100000, description: 'UC-T10 5 — devolução a fornecedor acima deste valor exige aprovação' })
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) returnApprovalLimit?: number;
  @ApiPropertyOptional({ default: true, description: 'UC-T10 — retorno à origem por dano ou engano dispensa aprovação' })
  @IsOptional() @IsBoolean() returnAutoApproveTransfers?: boolean;
  @ApiPropertyOptional({ default: 14, description: 'UC-S16 — IVA (%) nas vendas quando o produto não tem taxa própria' })
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100) saleTaxRate?: number;
  @ApiPropertyOptional({ default: true, description: 'UC-S16 — os preços de venda já incluem IVA' })
  @IsOptional() @IsBoolean() salePricesIncludeTax?: boolean;
}

export class CreateBusinessUnitDto extends UpdateBusinessUnitDto {
  @ApiProperty() @IsString() @Length(2, 10) declare code: string;
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(150) declare name: string;
}

export class ChangeStatusDto {
  @ApiProperty({ enum: ['ACTIVE', 'INACTIVE'] }) @IsIn(['ACTIVE', 'INACTIVE']) status: 'ACTIVE' | 'INACTIVE';
}

export class BusinessUnitResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() organizationId: string;
  @ApiProperty() code: string;
  @ApiProperty() name: string;
  @ApiPropertyOptional() nif: string | null;
  @ApiPropertyOptional() address: string | null;
  @ApiPropertyOptional() province: string | null;
  @ApiPropertyOptional() municipality: string | null;
  @ApiPropertyOptional() phone: string | null;
  @ApiPropertyOptional() email: string | null;
  @ApiPropertyOptional() managerUserId: string | null;
  @ApiProperty() currency: string;
  @ApiProperty() requiresInternalTransferApproval: boolean;
  @ApiProperty() blindReceiving: boolean;
  @ApiProperty() allowSelfApproval: boolean;
  @ApiProperty() requisitionStockVisible: boolean;
  @ApiProperty() requisitionStockVisibleToOperators: boolean;
  @ApiProperty() costVarianceAlertPct: number;
  @ApiProperty() minShelfLifeDays: number;
  @ApiProperty() transitAlertDays: number;
  @ApiProperty() adjustmentAutoApproveLimit: number;
  @ApiProperty() inventoryApprovalLimit: number;
  @ApiProperty() inventoryTolerancePct: number;
  @ApiProperty() returnApprovalLimit: number;
  @ApiProperty() returnAutoApproveTransfers: boolean;
  @ApiProperty() saleTaxRate: number;
  @ApiProperty() salePricesIncludeTax: boolean;
  @ApiProperty() status: string;
  @ApiProperty() createdAt: Date;
}
