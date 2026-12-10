import { Inject, Injectable, Logger } from '@nestjs/common';
import { IMailer, MAILER } from '@/shared/application/ports/mailer.port';
import { renderEmail } from '@/shared/infrastructure/mail/email-layout';

export type InvitationKind = 'NEW_USER' | 'RESEND' | 'FOUNDER' | 'SUPER_ADMIN_RECOVERY';

/**
 * Convite de ativação por email (UC-S03 / UC-S15). O link continua a ser devolvido ao Admin
 * como alternativa, caso o email não chegue.
 */
@Injectable()
export class InvitationMailer {
  private readonly logger = new Logger(InvitationMailer.name);

  constructor(@Inject(MAILER) private readonly mailer: IMailer) {}

  async send(
    to: { name: string; email: string; organizationId: string | null },
    activationUrl: string,
    kind: InvitationKind,
    context: { organizationName?: string | null; invitedBy?: string | null } = {},
  ): Promise<void> {
    const where = context.organizationName ? ` na Organização ${context.organizationName}` : '';
    const intro: Record<InvitationKind, string> = {
      NEW_USER: `Foi criada uma conta StockMan para si${where}.`,
      RESEND: `Foi gerado um novo convite para a sua conta StockMan${where}. Os links enviados anteriormente deixaram de funcionar.`,
      FOUNDER: `A Organização ${context.organizationName ?? ''} foi criada no StockMan e foi indicado como o primeiro Super Admin de UN.`,
      SUPER_ADMIN_RECOVERY: `Foi criada uma conta de Super Admin de UN para si${where}.`,
    };
    try {
      const { html, text } = renderEmail({
        title: 'Ative a sua conta StockMan',
        preheader: 'Defina a sua password para começar a usar o StockMan',
        greeting: `Olá ${to.name},`,
        paragraphs: [
          intro[kind],
          'Para ativar a conta, defina a sua password no link abaixo. O link é válido durante 72 horas.',
          ...(context.invitedBy ? [`Convite enviado por ${context.invitedBy}.`] : []),
        ],
        details: [['Email de acesso', to.email]],
        action: { label: 'Ativar conta', url: activationUrl },
        warning: 'Não partilhe este link. Se não esperava este convite, ignore este email.',
      });
      await this.mailer.send({
        to: to.email,
        subject: 'Convite para o StockMan — ative a sua conta',
        html,
        text,
        template: 'USER_INVITATION',
        organizationId: to.organizationId,
      });
    } catch (error: unknown) {
      this.logger.error(`Falha ao enfileirar o convite para ${to.email}`, error instanceof Error ? error.stack : String(error));
    }
  }
}
