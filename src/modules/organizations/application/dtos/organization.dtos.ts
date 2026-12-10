import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class OrganizationDetailsDto {
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(150) name: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) nif?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(250) address?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) country?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @ApiPropertyOptional() @IsOptional() @IsEmail() email?: string;
  @ApiPropertyOptional({ default: 'AOA' }) @IsOptional() @IsString() @Length(3, 3) currency?: string;
  @ApiPropertyOptional({ enum: ['pt', 'en'] }) @IsOptional() @IsIn(['pt', 'en']) locale?: string;
  @ApiPropertyOptional({ description: 'UC-A01 — 2FA obrigatório para todos os utilizadores' })
  @IsOptional() @IsBoolean() requireTwoFactor?: boolean;
}

export class FounderDto {
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(150) name: string;
  @ApiProperty() @IsEmail() email: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) phone?: string;
}

export class CreateOrganizationDto extends OrganizationDetailsDto {
  @ApiProperty({ description: '2 a 10 caracteres alfanuméricos' }) @IsString() @Length(2, 10) code: string;
  @ApiProperty({ type: FounderDto }) @ValidateNested() @Type(() => FounderDto) founder: FounderDto;
  @ApiPropertyOptional({ description: 'Copiar modelo base (unidades de medida)', default: true })
  @IsOptional() @IsBoolean() seedDefaults?: boolean;
}

export class UpdateOrganizationDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(2) @MaxLength(150) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) nif?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(250) address?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) country?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @ApiPropertyOptional() @IsOptional() @IsEmail() email?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(3, 3) currency?: string;
  @ApiPropertyOptional({ enum: ['pt', 'en'] }) @IsOptional() @IsIn(['pt', 'en']) locale?: string;
  @ApiPropertyOptional({ description: 'UC-A01 — 2FA obrigatório para todos os utilizadores' })
  @IsOptional() @IsBoolean() requireTwoFactor?: boolean;
}

export class ChangeOrganizationStatusDto {
  @ApiProperty({ enum: ['ACTIVE', 'INACTIVE'] }) @IsIn(['ACTIVE', 'INACTIVE']) status: 'ACTIVE' | 'INACTIVE';
  @ApiProperty() @IsString() @MinLength(5) @MaxLength(500) reason: string;
  @ApiPropertyOptional({ description: 'Obrigatório ao desativar: nome exato da Organização' })
  @IsOptional() @IsString() confirmationName?: string;
}

export class RecoverySuperAdminDto extends FounderDto {
  @ApiProperty({ description: 'Motivo obrigatório (UC-S15 A4)' }) @IsString() @MinLength(5) @MaxLength(500) reason: string;
}

export class OrganizationResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() code: string;
  @ApiProperty() name: string;
  @ApiPropertyOptional() nif: string | null;
  @ApiPropertyOptional() address: string | null;
  @ApiPropertyOptional() country: string | null;
  @ApiPropertyOptional() phone: string | null;
  @ApiPropertyOptional() email: string | null;
  @ApiProperty() currency: string;
  @ApiProperty() locale: string;
  @ApiProperty() status: string;
  @ApiProperty() requireTwoFactor: boolean;
  @ApiProperty() createdAt: Date;
}

export class CreateOrganizationResponseDto {
  @ApiProperty({ type: OrganizationResponseDto }) organization: OrganizationResponseDto;
  @ApiProperty() founderId: string;
  @ApiProperty({ description: 'Link de ativação do primeiro Super Admin de UN' }) founderActivationUrl: string;
}
