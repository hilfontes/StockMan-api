import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsEmail, IsIn, IsNumber, IsOptional, IsString, IsUUID, Length, Max, MaxLength, Min, MinLength } from 'class-validator';
import { PaginationQueryDto } from '@/shared/application/dtos/pagination.dto';
import { STOCK_POINT_TYPES, StockPointType } from '../../domain/stock-point.entity';

export class UpdateStockPointDto {
  @ApiPropertyOptional({ description: 'Só editável sem movimentos' }) @IsOptional() @IsString() @Length(2, 10) code?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(2) @MaxLength(150) name?: string;
  @ApiPropertyOptional({ enum: STOCK_POINT_TYPES }) @IsOptional() @IsIn(STOCK_POINT_TYPES) type?: StockPointType;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(250) address?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) province?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) municipality?: string;
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(-90) @Max(90) latitude?: number;
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(-180) @Max(180) longitude?: number;
  @ApiPropertyOptional() @IsOptional() @IsUUID() responsibleUserId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @ApiPropertyOptional() @IsOptional() @IsEmail() email?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() sellable?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() canSendTransfers?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() canReceiveTransfers?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() canReceiveFromSuppliers?: boolean;
}

export class CreateStockPointDto extends UpdateStockPointDto {
  @ApiProperty() @IsUUID() businessUnitId: string;
  @ApiProperty() @IsString() @Length(2, 10) declare code: string;
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(150) declare name: string;
  @ApiProperty({ enum: STOCK_POINT_TYPES }) @IsIn(STOCK_POINT_TYPES) declare type: StockPointType;
}

export class ListStockPointsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID() businessUnitId?: string;
}

export class StockPointResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() organizationId: string;
  @ApiProperty() businessUnitId: string;
  @ApiProperty() code: string;
  @ApiProperty() name: string;
  @ApiProperty({ enum: STOCK_POINT_TYPES }) type: StockPointType;
  @ApiPropertyOptional() address: string | null;
  @ApiPropertyOptional() province: string | null;
  @ApiPropertyOptional() municipality: string | null;
  @ApiPropertyOptional() latitude: number | null;
  @ApiPropertyOptional() longitude: number | null;
  @ApiPropertyOptional() responsibleUserId: string | null;
  @ApiPropertyOptional() phone: string | null;
  @ApiPropertyOptional() email: string | null;
  @ApiProperty() sellable: boolean;
  @ApiProperty() canSendTransfers: boolean;
  @ApiProperty() canReceiveTransfers: boolean;
  @ApiProperty() canReceiveFromSuppliers: boolean;
  @ApiProperty() status: string;
  @ApiProperty() createdAt: Date;
}
