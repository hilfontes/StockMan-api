import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Paginated, PaginationQueryDto } from '@/shared/application/dtos/pagination.dto';
import { AuthContext, ROLES } from '@/shared/domain/auth-context';
import { CurrentUser } from '@/shared/presentation/decorators/current-user.decorator';
import { Public } from '@/shared/presentation/decorators/public.decorator';
import { Roles } from '@/shared/presentation/decorators/roles.decorator';
import {
  ActivateAccountDto,
  ChangePasswordDto,
  CurrentPasswordDto,
  DisableTwoFactorDto,
  ForgotPasswordDto,
  LoginDto,
  LoginResponseDto,
  LoginResultDto,
  LogoutDto,
  MfaChallengeDto,
  MfaVerifyDto,
  ResetPasswordDto,
  ResetTokenDto,
  TwoFactorCodeDto,
  TwoFactorSetupResponseDto,
} from '../application/dtos/auth.dtos';
import { SessionContext } from '../application/ports/session.ports';
import { ActivateAccountUseCase } from '../application/use-cases/activate-account.use-case';
import { GetSessionUseCase } from '../application/use-cases/get-session.use-case';
import { LoginUseCase } from '../application/use-cases/login.use-case';
import { PasswordUseCases } from '../application/use-cases/password.use-cases';
import { MySessionRow, SessionUseCases } from '../application/use-cases/session.use-cases';
import { TwoFactorStatus, TwoFactorUseCases } from '../application/use-cases/two-factor.use-cases';
import { ResetTokenStatus } from '../domain/security-policy';

const ALL_ROLES = [...ROLES];

@ApiTags('auth')
@Controller({ path: 'auth', version: '1' })
export class AuthController {
  constructor(
    private readonly login: LoginUseCase,
    private readonly activate: ActivateAccountUseCase,
    private readonly session: GetSessionUseCase,
    private readonly twoFactor: TwoFactorUseCases,
    private readonly passwords: PasswordUseCases,
    private readonly sessions: SessionUseCases,
  ) {}

  // ── Público ──────────────────────────────────────────────────────────────────

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'UC-A01 — Login com email e password (devolve o token ou um desafio 2FA)' })
  doLogin(@Body() dto: LoginDto): Promise<LoginResultDto> {
    return this.login.execute(dto);
  }

  @Public()
  @Post('2fa/verify')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'UC-A01 5–8 — Código TOTP ou de recuperação do desafio 2FA' })
  verifyTwoFactor(@Body() dto: MfaVerifyDto): Promise<LoginResponseDto> {
    return this.twoFactor.verifyLogin(dto);
  }

  @Public()
  @Post('2fa/setup')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'UC-A01 1.3 — Onboarding: novo segredo TOTP (QR e chave manual)' })
  setupTwoFactor(@Body() dto: MfaChallengeDto): Promise<TwoFactorSetupResponseDto> {
    return this.twoFactor.setupForLogin(dto);
  }

  @Public()
  @Post('2fa/setup/confirm')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'UC-A01 1.3 — Confirmar o onboarding com um código e entrar (devolve os códigos de recuperação)' })
  confirmTwoFactorSetup(@Body() dto: MfaVerifyDto): Promise<LoginResponseDto> {
    return this.twoFactor.confirmSetupForLogin(dto);
  }

  @Public()
  @Post('activate')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Ativar conta e definir password (link do convite)' })
  doActivate(@Body() dto: ActivateAccountDto): Promise<{ email: string }> {
    return this.activate.execute(dto);
  }

  @Public()
  @Post('password/forgot')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'UC-A02 1–5 — Pedir link de redefinição (resposta sempre genérica)' })
  forgotPassword(@Body() dto: ForgotPasswordDto): Promise<{ message: string }> {
    return this.passwords.forgot(dto);
  }

  @Public()
  @Post('password/reset/validate')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'UC-A02 7 — Estado do link (VALID, EXPIRED, USED, INVALID)' })
  validateResetToken(@Body() dto: ResetTokenDto): Promise<{ status: ResetTokenStatus; expiresAt: Date | null }> {
    return this.passwords.validate(dto.token);
  }

  @Public()
  @Post('password/reset')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'UC-A02 9–13 — Definir nova password (token de uso único)' })
  resetPassword(@Body() dto: ResetPasswordDto): Promise<{ email: string; locked: boolean }> {
    return this.passwords.reset(dto);
  }

  // ── Sessão atual ─────────────────────────────────────────────────────────────

  @Get('me')
  @ApiBearerAuth()
  @Roles(...ALL_ROLES)
  @ApiOperation({ summary: 'Sessão: utilizador, Organização, UN/pontos acessíveis e limites de inatividade' })
  me(@CurrentUser() actor: AuthContext): Promise<SessionContext> {
    return this.session.execute(actor);
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth()
  @Roles(...ALL_ROLES)
  @ApiOperation({ summary: 'UC-A03 6 — Terminar a sessão atual' })
  async logout(@CurrentUser() actor: AuthContext, @Body() dto: LogoutDto): Promise<void> {
    await this.sessions.logout(actor, dto.reason);
  }

  @Post('keep-alive')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @Roles(...ALL_ROLES)
  @ApiOperation({ summary: 'UC-A03 — "Manter sessão ativa": reinicia o contador de inatividade' })
  keepAlive(@CurrentUser() actor: AuthContext) {
    return this.sessions.keepAlive(actor);
  }

  @Get('sessions')
  @ApiBearerAuth()
  @Roles(...ALL_ROLES)
  @ApiOperation({ summary: 'UC-A03 3 — As minhas sessões (histórico)' })
  mySessions(@CurrentUser() actor: AuthContext, @Query() query: PaginationQueryDto): Promise<Paginated<MySessionRow>> {
    return this.sessions.mySessions(actor, query);
  }

  @Post('sessions/end-others')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @Roles(...ALL_ROLES)
  @ApiOperation({ summary: 'UC-A03 — Terminar as outras sessões' })
  endOthers(@CurrentUser() actor: AuthContext): Promise<{ ended: number }> {
    return this.sessions.endOtherSessions(actor);
  }

  // ── Segurança da conta (perfil) ──────────────────────────────────────────────

  @Post('password/change')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth()
  @Roles(...ALL_ROLES)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Alterar password (exige a atual; termina as outras sessões)' })
  async changePassword(@CurrentUser() actor: AuthContext, @Body() dto: ChangePasswordDto): Promise<void> {
    await this.passwords.change(actor, dto);
  }

  @Get('2fa')
  @ApiBearerAuth()
  @Roles(...ALL_ROLES)
  @ApiOperation({ summary: 'Estado da verificação em dois passos' })
  twoFactorStatus(@CurrentUser() actor: AuthContext): Promise<TwoFactorStatus> {
    return this.twoFactor.status(actor);
  }

  @Post('2fa/enable')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @Roles(...ALL_ROLES)
  @ApiOperation({ summary: 'Ativar 2FA: novo segredo TOTP' })
  startEnable(@CurrentUser() actor: AuthContext): Promise<TwoFactorSetupResponseDto> {
    return this.twoFactor.startEnable(actor);
  }

  @Post('2fa/enable/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @Roles(...ALL_ROLES)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Ativar 2FA: confirmar com um código (devolve os códigos de recuperação)' })
  confirmEnable(@CurrentUser() actor: AuthContext, @Body() dto: TwoFactorCodeDto): Promise<{ recoveryCodes: string[] }> {
    return this.twoFactor.confirmEnable(actor, dto.code);
  }

  @Post('2fa/disable')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth()
  @Roles(...ALL_ROLES)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Desativar 2FA (password + código; não permitido quando obrigatório)' })
  async disable(@CurrentUser() actor: AuthContext, @Body() dto: DisableTwoFactorDto): Promise<void> {
    await this.twoFactor.disable(actor, dto);
  }

  @Post('2fa/recovery-codes')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @Roles(...ALL_ROLES)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Gerar novos códigos de recuperação (exige a password)' })
  regenerate(@CurrentUser() actor: AuthContext, @Body() dto: CurrentPasswordDto): Promise<{ recoveryCodes: string[] }> {
    return this.twoFactor.regenerateRecoveryCodes(actor, dto.password);
  }
}
