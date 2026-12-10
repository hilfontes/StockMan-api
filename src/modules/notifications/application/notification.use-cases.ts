import { Inject, Injectable } from '@nestjs/common';
import { Paginated } from '@/shared/application/dtos/pagination.dto';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { NOTIFICATION_GROUPS, NOTIFICATION_TYPES, NotificationGroup, isNotificationType } from '@/shared/application/ports/notifier.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { BusinessRuleViolationError, EntityNotFoundError, InvalidDataError } from '@/shared/domain/errors/domain.error';
import { MailerService } from '@/shared/infrastructure/mail/mailer.service';
import { INotificationRepository, NOTIFICATION_REPOSITORY, NotificationRow, OutboxRow } from '../domain/notification-repository.interface';
import { preferenceMap } from '../domain/recipient-rules';
import { ListNotificationsQueryDto, ListOutboxQueryDto, NotificationView, PreferencesView, SavePreferencesDto } from './notification.dtos';

function toView(n: NotificationRow): NotificationView {
  return { ...n, read: n.readAt !== null, emailed: n.emailedAt !== null };
}

/** Sino e página de notificações do utilizador autenticado (00-visao-geral 5.2.4). */
@Injectable()
export class NotificationUseCases {
  constructor(@Inject(NOTIFICATION_REPOSITORY) private readonly repo: INotificationRepository) {}

  async list(actor: AuthContext, q: ListNotificationsQueryDto): Promise<Paginated<NotificationView> & { unread: number }> {
    const { items, total, unread } = await this.repo.list({ userId: actor.userId, unreadOnly: q.unread === true, page: q.page, pageSize: q.pageSize });
    return { items: items.map(toView), total, page: q.page, pageSize: q.pageSize, unread };
  }

  async unreadCount(actor: AuthContext): Promise<{ unread: number }> {
    return { unread: await this.repo.unreadCount(actor.userId) };
  }

  async markRead(actor: AuthContext, id: string): Promise<void> {
    if (!(await this.repo.markRead(actor.userId, id))) throw new EntityNotFoundError('Notificação', id);
  }

  async markAllRead(actor: AuthContext): Promise<{ updated: number }> {
    return { updated: await this.repo.markAllRead(actor.userId) };
  }

  /** UC-S11 "Preferências": o utilizador pode desativar emails (não as notificações no sistema). */
  async preferences(actor: AuthContext): Promise<PreferencesView> {
    const prefs = await this.repo.preferences(actor.userId);
    if (!prefs) throw new EntityNotFoundError('Utilizador', actor.userId);
    const map = preferenceMap(prefs.emailPreferences);
    const groups = (Object.keys(NOTIFICATION_GROUPS) as NotificationGroup[]).map((key) => ({
      key,
      label: NOTIFICATION_GROUPS[key],
      types: Object.entries(NOTIFICATION_TYPES)
        .filter(([, def]) => def.group === key)
        .map(([type, def]) => ({ type, label: def.label, email: map[type] !== false })),
    }));
    return { email: prefs.email, emailNotifications: prefs.emailNotifications, groups };
  }

  async savePreferences(actor: AuthContext, dto: SavePreferencesDto): Promise<PreferencesView> {
    const types: Record<string, boolean> = {};
    for (const [type, enabled] of Object.entries(dto.types)) {
      if (!isNotificationType(type)) throw new InvalidDataError(`Tipo de notificação desconhecido: ${type}`);
      if (typeof enabled !== 'boolean') throw new InvalidDataError(`Valor inválido para ${type}`);
      // Só se guardam as exceções (ausente = ativo)
      if (!enabled) types[type] = false;
    }
    await this.repo.savePreferences(actor.userId, dto.emailNotifications, types);
    return this.preferences(actor);
  }
}

/** Área "Plataforma" — consulta da fila de emails e reenvio das falhas. */
@Injectable()
export class EmailOutboxUseCases {
  constructor(
    @Inject(NOTIFICATION_REPOSITORY) private readonly repo: INotificationRepository,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
    private readonly mailer: MailerService,
  ) {}

  async list(actor: AuthContext, q: ListOutboxQueryDto): Promise<Paginated<OutboxRow> & { templates: string[]; devMode: boolean }> {
    AccessPolicy.assertPlatformAdmin(actor);
    const [{ items, total }, templates] = await Promise.all([
      this.repo.listOutbox({ page: q.page, pageSize: q.pageSize, status: q.status, template: q.template, search: q.search?.trim() || undefined }),
      this.repo.outboxTemplates(),
    ]);
    return { items, total, page: q.page, pageSize: q.pageSize, templates, devMode: this.mailer.isDevMode };
  }

  async resend(actor: AuthContext, id: string): Promise<void> {
    AccessPolicy.assertPlatformAdmin(actor);
    const status = await this.repo.outboxStatus(id);
    if (!status) throw new EntityNotFoundError('Email', id);
    if (status !== 'FAILED') throw new BusinessRuleViolationError('Só emails com falha podem ser reenviados', 'EMAIL_NOT_FAILED');
    await this.repo.resetForResend(id);
    await this.audit.record({ organizationId: null, userId: actor.userId, action: 'EMAIL_RESENT', entityType: 'EmailOutbox', entityId: id });
    // Entrega imediata pela tarefa de reenvio (reserva a linha; sem duplicados).
    void this.mailer.retryPending();
  }
}
