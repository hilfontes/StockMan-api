import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Paginated } from '@/shared/application/dtos/pagination.dto';
import { AuthContext } from '@/shared/domain/auth-context';
import { CurrentUser } from '@/shared/presentation/decorators/current-user.decorator';
import { Roles } from '@/shared/presentation/decorators/roles.decorator';
import { ListSessionsQueryDto, ReasonDto, UpdatePlatformSettingsDto } from '../application/dtos/auth.dtos';
import { AccountAdminUseCases } from '../application/use-cases/account-admin.use-cases';
import { ActiveSessionView, SessionUseCases } from '../application/use-cases/session.use-cases';
import { SecuritySettings } from '../domain/security-policy';
import { LockedUserRow } from '../domain/security-repository.interface';

/** UC-A03 4 — Sessões ativas (Super Admin: Organização; Admin da UN: a sua UN; Plataforma: todas). */
@ApiTags('sessions')
@ApiBearerAuth()
@Controller({ path: 'sessions', version: '1' })
@Roles('PLATFORM_ADMIN', 'SUPER_ADMIN', 'BU_ADMIN')
export class SessionsController {
  constructor(private readonly sessions: SessionUseCases) {}

  @Get()
  @ApiOperation({ summary: 'UC-A03 4.1.1 — Sessões ativas no âmbito do Admin' })
  list(@CurrentUser() actor: AuthContext, @Query() query: ListSessionsQueryDto): Promise<Paginated<ActiveSessionView>> {
    return this.sessions.listActive(actor, query);
  }

  @Post(':id/end')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'UC-A03 4.1.2 — Forçar o logout de uma sessão (motivo obrigatório)' })
  async end(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto): Promise<void> {
    await this.sessions.forceEnd(actor, id, dto.reason);
  }

  @Post('users/:userId/end')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'UC-A03 4.1.3 — Forçar o logout de todas as sessões de um utilizador' })
  endUser(
    @CurrentUser() actor: AuthContext,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: ReasonDto,
  ): Promise<{ ended: number }> {
    return this.sessions.forceEndUser(actor, userId, dto.reason);
  }
}

/** UC-A04 / UC-A01 — Desbloqueio de contas e reposição do 2FA pelo Admin. */
@ApiTags('security')
@ApiBearerAuth()
@Controller({ path: 'security', version: '1' })
@Roles('PLATFORM_ADMIN', 'SUPER_ADMIN', 'BU_ADMIN')
export class SecurityAdminController {
  constructor(private readonly accounts: AccountAdminUseCases) {}

  @Get('locked-users')
  @ApiOperation({ summary: 'UC-A04 — Contas bloqueadas no âmbito do Admin' })
  locked(@CurrentUser() actor: AuthContext): Promise<LockedUserRow[]> {
    return this.accounts.listLocked(actor);
  }

  @Post('users/:id/unlock')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'UC-A04 — Desbloquear conta (motivo obrigatório; nunca a própria)' })
  async unlock(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto): Promise<void> {
    await this.accounts.unlock(actor, id, dto.reason);
  }

  @Post('users/:id/2fa/reset')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'UC-A01 — Repor a verificação em dois passos (ex.: perda do telemóvel)' })
  async resetTwoFactor(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto): Promise<void> {
    await this.accounts.resetTwoFactor(actor, id, dto.reason);
  }
}

/** UC-A03 1.4 / 3.1 — Definições globais de segurança (Administrador da Plataforma). */
@ApiTags('platform')
@ApiBearerAuth()
@Controller({ path: 'platform/settings', version: '1' })
@Roles('PLATFORM_ADMIN')
export class PlatformSettingsController {
  constructor(private readonly sessions: SessionUseCases) {}

  @Get()
  get(): Promise<SecuritySettings> {
    return this.sessions.getSettings();
  }

  @Patch()
  @ApiOperation({ summary: 'Alterar timeouts, sessão única, bloqueio e 2FA da plataforma (auditado)' })
  update(@CurrentUser() actor: AuthContext, @Body() dto: UpdatePlatformSettingsDto): Promise<SecuritySettings> {
    return this.sessions.updateSettings(actor, dto);
  }
}
