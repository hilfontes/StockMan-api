import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsEmail, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import { PaginationQueryDto } from '@/shared/application/dtos/pagination.dto';

export class LoginDto {
  @ApiProperty() @IsEmail() email: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(200) password: string;
}

const PASSWORD_HINT = 'Mínimo 8 caracteres, com maiúscula, número e carácter especial';

export class ActivateAccountDto {
  @ApiProperty() @IsString() @MinLength(10) token: string;
  @ApiProperty({ description: PASSWORD_HINT }) @IsString() @MinLength(1) @MaxLength(200) password: string;
}

/** Sessão emitida (login concluído). Compatível com a resposta anterior (accessToken, expiresIn, userId, role). */
export class LoginResponseDto {
  @ApiProperty() accessToken: string;
  @ApiProperty() expiresIn: string;
  @ApiProperty() userId: string;
  @ApiProperty() role: string;
  @ApiProperty() sessionId: string;
  @ApiProperty({ description: 'UC-A03 2.2 — sessões anteriores terminadas (sessão única)' }) previousSessionEnded: boolean;
  @ApiPropertyOptional({ description: 'Códigos de recuperação (apenas ao ativar o 2FA)', type: [String] }) recoveryCodes?: string[];
  @ApiPropertyOptional({ description: 'Códigos de recuperação restantes (ao entrar com um código de recuperação)' })
  recoveryCodesRemaining?: number;
}

/** A password está correta mas falta o 2FA (UC-A01 passo 4). */
export class MfaChallengeResponseDto {
  @ApiProperty() twoFactorRequired: true;
  @ApiProperty({ description: 'O 2FA é obrigatório mas ainda não foi configurado (onboarding)' }) setupRequired: boolean;
  @ApiProperty() challengeToken: string;
  @ApiProperty() challengeExpiresIn: number;
}

export type LoginResultDto = LoginResponseDto | MfaChallengeResponseDto;

export class MfaChallengeDto {
  @ApiProperty() @IsString() @MinLength(10) @MaxLength(2000) challengeToken: string;
}

export class MfaVerifyDto extends MfaChallengeDto {
  @ApiProperty({ description: 'Código de 6 dígitos ou código de recuperação (XXXX-XXXX)' })
  @IsString() @MinLength(6) @MaxLength(20) code: string;
}

export class TwoFactorCodeDto {
  @ApiProperty() @IsString() @MinLength(6) @MaxLength(20) code: string;
}

export class DisableTwoFactorDto extends TwoFactorCodeDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(200) password: string;
}

export class CurrentPasswordDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(200) password: string;
}

export class TwoFactorSetupResponseDto {
  @ApiProperty({ description: 'Chave para introdução manual (base32)' }) secret: string;
  @ApiProperty({ description: 'URI otpauth:// para o código QR' }) otpauthUrl: string;
  @ApiProperty() accountName: string;
}

export class ForgotPasswordDto {
  @ApiProperty() @IsEmail() email: string;
}

export class ResetTokenDto {
  @ApiProperty() @IsString() @MinLength(10) @MaxLength(200) token: string;
}

export class ResetPasswordDto extends ResetTokenDto {
  @ApiProperty({ description: PASSWORD_HINT }) @IsString() @MinLength(1) @MaxLength(200) password: string;
}

export class ChangePasswordDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(200) currentPassword: string;
  @ApiProperty({ description: PASSWORD_HINT }) @IsString() @MinLength(1) @MaxLength(200) newPassword: string;
}

export class LogoutDto {
  @ApiPropertyOptional({ enum: ['LOGOUT', 'IDLE_TIMEOUT'], description: 'IDLE_TIMEOUT quando o browser termina a sessão por inatividade' })
  @IsOptional() @IsIn(['LOGOUT', 'IDLE_TIMEOUT']) reason?: 'LOGOUT' | 'IDLE_TIMEOUT';
}

export class ReasonDto {
  @ApiProperty({ description: 'Motivo obrigatório (mínimo 10 caracteres)' }) @IsString() @MinLength(10) @MaxLength(500) reason: string;
}

export class ListSessionsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID() businessUnitId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() userId?: string;
}

export class UpdatePlatformSettingsDto {
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(5) @Max(480) sessionIdleMinutes?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(5) @Max(720) sessionIdleMinutesExtended?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(30) sessionWarningMinutes?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() singleSessionPerUser?: boolean;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(3) @Max(20) maxFailedLogins?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(5) @Max(1440) failedLoginResetMinutes?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() requireTwoFactorPlatformAdmins?: boolean;
}
