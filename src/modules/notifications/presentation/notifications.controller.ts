import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthContext, ROLES } from '@/shared/domain/auth-context';
import { InvalidDataError } from '@/shared/domain/errors/domain.error';
import { CurrentUser } from '@/shared/presentation/decorators/current-user.decorator';
import { Roles } from '@/shared/presentation/decorators/roles.decorator';
import { NotificationJobsService } from '../application/notification-jobs.service';
import { ListNotificationsQueryDto, ListOutboxQueryDto, NOTIFICATION_JOBS, NotificationJob, SavePreferencesDto } from '../application/notification.dtos';
import { EmailOutboxUseCases, NotificationUseCases } from '../application/notification.use-cases';

/**
 * Notificações do utilizador autenticado (sino, página e preferências de email). Dados pessoais,
 * não da Organização: também acessíveis ao Administrador da Plataforma.
 */
@ApiTags('notifications')
@ApiBearerAuth()
@Controller({ path: 'notifications', version: '1' })
@Roles(...ROLES)
export class NotificationsController {
  constructor(private readonly uc: NotificationUseCases) {}

  @Get()
  @ApiOperation({ summary: 'Listar as minhas notificações (paginado; filtro "não lidas")' })
  list(@CurrentUser() actor: AuthContext, @Query() query: ListNotificationsQueryDto) {
    return this.uc.list(actor, query);
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'Contador do sino (00-visao-geral 5.2.4)' })
  unreadCount(@CurrentUser() actor: AuthContext) {
    return this.uc.unreadCount(actor);
  }

  @Post('read-all')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Marcar todas como lidas' })
  markAllRead(@CurrentUser() actor: AuthContext) {
    return this.uc.markAllRead(actor);
  }

  @Post(':id/read')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Marcar uma notificação como lida' })
  markRead(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.uc.markRead(actor, id);
  }

  @Get('preferences')
  @ApiOperation({ summary: 'Preferências de email (interruptor geral e por tipo)' })
  preferences(@CurrentUser() actor: AuthContext) {
    return this.uc.preferences(actor);
  }

  @Put('preferences')
  @ApiOperation({ summary: 'Guardar preferências de email (as notificações no sistema não podem ser desativadas)' })
  savePreferences(@CurrentUser() actor: AuthContext, @Body() dto: SavePreferencesDto) {
    return this.uc.savePreferences(actor, dto);
  }
}

/** Área "Plataforma" — fila de emails enviados e disparo manual das tarefas de notificação. */
@ApiTags('platform')
@ApiBearerAuth()
@Controller({ path: 'platform', version: '1' })
@Roles('PLATFORM_ADMIN')
export class PlatformEmailsController {
  constructor(
    private readonly outbox: EmailOutboxUseCases,
    private readonly jobs: NotificationJobsService,
  ) {}

  @Get('emails')
  @ApiOperation({ summary: 'Emails enviados (fila de saída) — sem corpo nem anexos' })
  list(@CurrentUser() actor: AuthContext, @Query() query: ListOutboxQueryDto) {
    return this.outbox.list(actor, query);
  }

  @Post('emails/:id/resend')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Reenviar um email com falha' })
  resend(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.outbox.resend(actor, id);
  }

  @Post('notification-jobs/:job/run')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Executar já uma tarefa de notificação (idempotente: low-stock-digest, lots-expiring, lots-expired, transit-overdue)' })
  runJob(@Param('job') job: string) {
    if (!NOTIFICATION_JOBS.includes(job as NotificationJob)) {
      throw new InvalidDataError(`Tarefa desconhecida. Use: ${NOTIFICATION_JOBS.join(', ')}`);
    }
    return this.jobs.run(job as NotificationJob);
  }
}
