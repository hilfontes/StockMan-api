import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import { PaginationQueryDto } from '@/shared/application/dtos/pagination.dto';
import { Permission, PERMISSIONS, Role, ROLES } from '@/shared/domain/auth-context';
import { ThemePreference, UserStatus } from '../../domain/user.entity';

const ORG_ROLES = ROLES.filter((r) => r !== 'PLATFORM_ADMIN');

export class CreateUserDto {
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(150) name: string;
  @ApiProperty() @IsEmail() email: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @ApiProperty({ enum: ORG_ROLES }) @IsIn(ORG_ROLES) role: Role;
  @ApiPropertyOptional({ description: 'Obrigatório exceto para SUPER_ADMIN' })
  @IsOptional() @IsUUID() businessUnitId?: string;
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() allStockPoints?: boolean;
  @ApiPropertyOptional({ type: [String] })
  @IsOptional() @IsArray() @ArrayUnique() @IsUUID('all', { each: true }) stockPointIds?: string[];
  @ApiPropertyOptional({ enum: PERMISSIONS, isArray: true })
  @IsOptional() @IsArray() @ArrayUnique() @IsIn(PERMISSIONS, { each: true }) permissions?: Permission[];
  @ApiPropertyOptional({ enum: ['pt', 'en'] }) @IsOptional() @IsIn(['pt', 'en']) locale?: string;
  @ApiPropertyOptional({ enum: ['system', 'light', 'dark'] })
  @IsOptional() @IsIn(['system', 'light', 'dark']) theme?: ThemePreference;
  @ApiPropertyOptional({ description: 'UC-A03 1.5 — utilizador em campo (timeout de inatividade alargado)' })
  @IsOptional() @IsBoolean() extendedSessionTimeout?: boolean;
}

export class UpdateUserDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(2) @MaxLength(150) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @ApiPropertyOptional({ enum: ORG_ROLES }) @IsOptional() @IsIn(ORG_ROLES) role?: Role;
  @ApiPropertyOptional({ description: 'Transferência entre UN da mesma Organização (apenas Super Admin)' })
  @IsOptional() @IsUUID() businessUnitId?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() allStockPoints?: boolean;
  @ApiPropertyOptional({ type: [String] })
  @IsOptional() @IsArray() @ArrayUnique() @IsUUID('all', { each: true }) stockPointIds?: string[];
  @ApiPropertyOptional({ enum: PERMISSIONS, isArray: true })
  @IsOptional() @IsArray() @ArrayUnique() @IsIn(PERMISSIONS, { each: true }) permissions?: Permission[];
  @ApiPropertyOptional({ description: 'UC-A03 1.5 — utilizador em campo (timeout de inatividade alargado)' })
  @IsOptional() @IsBoolean() extendedSessionTimeout?: boolean;
}

export class ChangeUserStatusDto {
  @ApiProperty({ enum: ['ACTIVE', 'INACTIVE'] }) @IsIn(['ACTIVE', 'INACTIVE']) status: 'ACTIVE' | 'INACTIVE';
}

export class UpdatePreferencesDto {
  @ApiPropertyOptional({ enum: ['pt', 'en'] }) @IsOptional() @IsIn(['pt', 'en']) locale?: string;
  @ApiPropertyOptional({ enum: ['system', 'light', 'dark'] })
  @IsOptional() @IsIn(['system', 'light', 'dark']) theme?: ThemePreference;
}

export class ListUsersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID() businessUnitId?: string;
  @ApiPropertyOptional({ enum: ORG_ROLES }) @IsOptional() @IsIn(ORG_ROLES) role?: Role;
  @ApiPropertyOptional({ enum: ['PENDING_ACTIVATION', 'ACTIVE', 'INACTIVE'] })
  @IsOptional() @Type(() => String) @IsIn(['PENDING_ACTIVATION', 'ACTIVE', 'INACTIVE'])
  userStatus?: UserStatus;
}

export class UserResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiProperty() email: string;
  @ApiPropertyOptional() phone: string | null;
  @ApiProperty({ enum: ROLES }) role: Role;
  @ApiProperty() status: UserStatus;
  @ApiPropertyOptional() organizationId: string | null;
  @ApiPropertyOptional() businessUnitId: string | null;
  @ApiProperty() allStockPoints: boolean;
  @ApiProperty({ type: [String] }) stockPointIds: string[];
  @ApiProperty({ enum: PERMISSIONS, isArray: true }) permissions: Permission[];
  @ApiProperty() locale: string;
  @ApiProperty() theme: ThemePreference;
  @ApiPropertyOptional() lastLoginAt: Date | null;
  @ApiProperty() extendedSessionTimeout: boolean;
  @ApiPropertyOptional({ description: 'UC-A04 — data do bloqueio (null = não bloqueada)' }) lockedAt: Date | null;
  @ApiPropertyOptional() lockedReason: string | null;
  @ApiProperty() twoFactorEnabled: boolean;
  @ApiProperty() createdAt: Date;
  @ApiPropertyOptional({ description: 'Link de ativação (também enviado por email; alternativa se o email não chegar)' })
  activationUrl?: string;
}
