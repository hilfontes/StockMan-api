import { Inject, Injectable, Logger } from '@nestjs/common';
import { IMailer, MAILER } from '@/shared/application/ports/mailer.port';
import { INotifier, NotificationType, NotifyInput } from '@/shared/application/ports/notifier.port';
import { APP_URLS, AppUrls } from '@/shared/application/ports/org-structure.port';
import { EmailContent, renderEmail } from '@/shared/infrastructure/mail/email-layout';
import { INotificationRepository, NOTIFICATION_REPOSITORY, NewNotification, RecipientUser } from '../domain/notification-repository.interface';
import { resolveRecipients, wantsEmail } from '../domain/recipient-rules';

const PREFERENCES_FOOTER =
  'Mensagem automática do StockMan. Pode desativar estes emails em Perfil > Notificações (as notificações no sistema mantêm-se).';

/** Pedido interno das tarefas agendadas: destinatários já resolvidos, email próprio por utilizador. */
export interface DirectNotification {
  user: RecipientUser;
  organizationId: string;
  type: NotificationType;
  title: string;
  body?: string;
  link?: string;
  entity?: { type: string; id: string };
  priority?: NewNotification['priority'];
  /** Conteúdo do email (null = só no sistema) */
  email?: EmailContent | null;
}

/**
 * Notificações no sistema e por email (implementação de INotifier). Nunca lança erro: uma falha
 * a notificar não pode anular uma operação de negócio já confirmada.
 */
@Injectable()
export class NotificationService implements INotifier {
  private readonly logger = new Logger('Notifications');

  constructor(
    @Inject(NOTIFICATION_REPOSITORY) private readonly repo: INotificationRepository,
    @Inject(MAILER) private readonly mailer: IMailer,
    @Inject(APP_URLS) private readonly urls: AppUrls,
  ) {}

  async notify(input: NotifyInput): Promise<void> {
    try {
      const users = await this.repo.recipientCandidates(input.organizationId);
      const pointUnits = await this.repo.pointUnits(input.organizationId, input.recipients.stockPoints?.ids ?? []);
      const ids = new Set(resolveRecipients(input.recipients, users, pointUnits, input.actorId));
      const recipients = users.filter((u) => ids.has(u.id));
      if (!recipients.length) return;

      await this.deliver(
        recipients.map((user) => ({
          user,
          organizationId: input.organizationId,
          type: input.type,
          title: input.title,
          body: input.body,
          link: input.link,
          entity: input.entity,
          priority: input.priority,
          email: wantsEmail(user, input.type, input.email)
            ? {
                title: input.title,
                preheader: input.body ?? input.title,
                greeting: `Olá ${user.name},`,
                paragraphs: input.body ? [input.body] : [],
                details: input.details,
                action: input.link ? { label: 'Abrir no StockMan', url: this.absolute(input.link) } : undefined,
                footer: PREFERENCES_FOOTER,
              }
            : null,
        })),
      );
    } catch (error: unknown) {
      this.logger.error(`Falha ao notificar ${input.type} (${input.entity?.type ?? ''} ${input.entity?.id ?? ''})`, error instanceof Error ? error.stack : String(error));
    }
  }

  /** Grava as notificações e envia os emails (o email só segue se o tipo estiver ativo para o utilizador). */
  async deliver(items: DirectNotification[]): Promise<void> {
    if (!items.length) return;
    const now = new Date();
    const emails = items.map((i) => (i.email && wantsEmail(i.user, i.type) ? i.email : null));
    await this.repo.create(
      items.map((i, idx) => ({
        organizationId: i.organizationId,
        userId: i.user.id,
        type: i.type,
        title: i.title.slice(0, 250),
        body: i.body ?? null,
        link: i.link ?? null,
        entityType: i.entity?.type ?? null,
        entityId: i.entity?.id ?? null,
        priority: i.priority ?? 'NORMAL',
        emailedAt: emails[idx] ? now : null,
      })),
    );
    for (const [idx, item] of items.entries()) {
      const content = emails[idx];
      if (!content) continue;
      try {
        const { html, text } = renderEmail({ footer: PREFERENCES_FOOTER, ...content });
        await this.mailer.send({ to: item.user.email, subject: content.title, html, text, template: item.type, organizationId: item.organizationId });
      } catch (error: unknown) {
        this.logger.warn(`Falha ao enviar email ${item.type} para ${item.user.email}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  absolute(link: string): string {
    return `${this.urls.frontendUrl.replace(/\/$/, '')}${link}`;
  }
}
