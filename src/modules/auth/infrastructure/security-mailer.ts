import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { IMailer, MAILER } from '@/shared/application/ports/mailer.port';
import { APP_URLS, AppUrls } from '@/shared/application/ports/org-structure.port';
import { renderEmail, EmailContent } from '@/shared/infrastructure/mail/email-layout';
import { RESET_TOKEN_TTL_MINUTES } from '../domain/security-policy';

interface Recipient {
  name: string;
  email: string;
  organizationId: string | null;
}

/**
 * Emails de segurança da conta (UC-A02/A03/A04). Uma falha ao enfileirar nunca interrompe a
 * operação de segurança (o erro é registado no log).
 */
@Injectable()
export class SecurityMailer {
  private readonly logger = new Logger(SecurityMailer.name);
  private readonly timeZone: string;

  constructor(
    @Inject(MAILER) private readonly mailer: IMailer,
    @Inject(APP_URLS) private readonly urls: AppUrls,
    config: ConfigService,
  ) {
    this.timeZone = config.get<string>('APP_TIMEZONE', 'Africa/Luanda');
  }

  formatDateTime(date: Date): string {
    return new Intl.DateTimeFormat('pt-PT', { dateStyle: 'long', timeStyle: 'short', timeZone: this.timeZone }).format(date);
  }

  private get loginUrl(): string {
    return `${this.urls.frontendUrl.replace(/\/$/, '')}/login`;
  }

  resetUrl(token: string): string {
    return `${this.urls.frontendUrl.replace(/\/$/, '')}/redefinir-password?token=${encodeURIComponent(token)}`;
  }

  passwordReset(to: Recipient, token: string): Promise<void> {
    return this.send(to, 'PASSWORD_RESET', 'Redefinição da password do StockMan', {
      title: 'Redefinir a password',
      greeting: `Olá ${to.name},`,
      paragraphs: [
        'Recebemos um pedido para redefinir a password da sua conta StockMan.',
        `O link abaixo é válido durante ${RESET_TOKEN_TTL_MINUTES} minutos e só pode ser usado uma vez.`,
      ],
      action: { label: 'Definir nova password', url: this.resetUrl(token) },
      warning: 'Não partilhe este link com ninguém. Se não pediu a redefinição, ignore este email: a sua password não é alterada.',
    });
  }

  passwordChanged(to: Recipient, at: Date, via: 'RESET' | 'SELF'): Promise<void> {
    return this.send(to, 'PASSWORD_CHANGED', 'A sua password do StockMan foi alterada', {
      title: 'Password alterada',
      greeting: `Olá ${to.name},`,
      paragraphs: [
        via === 'RESET'
          ? 'A password da sua conta StockMan foi redefinida com sucesso através do link enviado por email.'
          : 'A password da sua conta StockMan foi alterada no seu perfil.',
        'Por segurança, todas as outras sessões abertas foram terminadas.',
        'Recomendamos que altere a sua password regularmente e que não a reutilize noutros serviços.',
      ],
      details: [['Data e hora', this.formatDateTime(at)]],
      warning: 'Se não foi você a efetuar esta alteração, contacte imediatamente o administrador do sistema: a sua conta pode estar comprometida.',
      action: { label: 'Entrar no StockMan', url: this.loginUrl },
    });
  }

  accountLocked(to: Recipient, at: Date, attempts: number): Promise<void> {
    return this.send(to, 'ACCOUNT_LOCKED', 'A sua conta StockMan foi bloqueada', {
      title: 'Conta bloqueada',
      greeting: `Olá ${to.name},`,
      paragraphs: [
        `A sua conta foi bloqueada automaticamente após ${attempts} tentativas de login falhadas consecutivas.`,
        'Para voltar a entrar, contacte o administrador do sistema, que pode desbloquear a conta.',
      ],
      details: [['Data e hora', this.formatDateTime(at)]],
      warning: 'Se não foi você a tentar entrar, informe o administrador: alguém pode estar a tentar aceder à sua conta.',
    });
  }

  accountUnlocked(to: Recipient, at: Date, adminName: string): Promise<void> {
    return this.send(to, 'ACCOUNT_UNLOCKED', 'A sua conta StockMan foi desbloqueada', {
      title: 'Conta desbloqueada',
      greeting: `Olá ${to.name},`,
      paragraphs: ['A sua conta foi desbloqueada pelo administrador. Já pode voltar a entrar no StockMan.'],
      details: [
        ['Data e hora', this.formatDateTime(at)],
        ['Desbloqueada por', adminName],
      ],
      action: { label: 'Entrar no StockMan', url: this.loginUrl },
      warning: 'Se não se recorda de ter falhado o login, altere a sua password e informe o administrador.',
    });
  }

  twoFactorReset(to: Recipient, at: Date, adminName: string): Promise<void> {
    return this.send(to, 'TWO_FACTOR_RESET', 'A verificação em dois passos da sua conta foi reposta', {
      title: 'Verificação em dois passos reposta',
      greeting: `Olá ${to.name},`,
      paragraphs: [
        'O administrador repôs a verificação em dois passos da sua conta (por exemplo, por perda do telemóvel).',
        'A aplicação autenticadora e os códigos de recuperação anteriores deixaram de funcionar. Se o 2FA for obrigatório, configure-o de novo no próximo login.',
      ],
      details: [
        ['Data e hora', this.formatDateTime(at)],
        ['Reposta por', adminName],
      ],
      warning: 'Se não pediu esta reposição, contacte imediatamente o administrador do sistema.',
    });
  }

  twoFactorDisabled(to: Recipient, at: Date): Promise<void> {
    return this.send(to, 'TWO_FACTOR_DISABLED', 'A verificação em dois passos foi desativada', {
      title: 'Verificação em dois passos desativada',
      greeting: `Olá ${to.name},`,
      paragraphs: ['A verificação em dois passos foi desativada na sua conta StockMan.'],
      details: [['Data e hora', this.formatDateTime(at)]],
      warning: 'Se não foi você, altere a password e contacte imediatamente o administrador do sistema.',
    });
  }

  sessionForcedLogout(to: Recipient, at: Date, adminName: string, reason: string): Promise<void> {
    return this.send(to, 'SESSION_FORCED_LOGOUT', 'A sua sessão no StockMan foi terminada', {
      title: 'Sessão terminada pelo administrador',
      greeting: `Olá ${to.name},`,
      paragraphs: ['Uma ou mais sessões da sua conta foram terminadas pelo administrador. Pode voltar a entrar quando quiser.'],
      details: [
        ['Data e hora', this.formatDateTime(at)],
        ['Terminada por', adminName],
        ['Motivo', reason],
      ],
    });
  }

  sessionSuperseded(to: Recipient, at: Date, ip: string | null, userAgent: string | null): Promise<void> {
    return this.send(to, 'SESSION_SUPERSEDED', 'Nova sessão iniciada na sua conta StockMan', {
      title: 'Nova sessão iniciada',
      greeting: `Olá ${to.name},`,
      paragraphs: ['Foi iniciada uma nova sessão na sua conta e a sessão anterior foi terminada (apenas é permitida uma sessão ativa).'],
      details: [
        ['Data e hora', this.formatDateTime(at)],
        ['Endereço IP', ip ?? '—'],
        ['Dispositivo', userAgent ? userAgent.slice(0, 120) : '—'],
      ],
      warning: 'Se não foi você, altere a password e contacte o administrador do sistema.',
    });
  }

  private async send(to: Recipient, template: string, subject: string, content: EmailContent): Promise<void> {
    try {
      const { html, text } = renderEmail({ preheader: subject, ...content });
      await this.mailer.send({ to: to.email, subject, html, text, template, organizationId: to.organizationId });
    } catch (error: unknown) {
      this.logger.error(`Falha ao enfileirar o email ${template} para ${to.email}`, error instanceof Error ? error.stack : String(error));
    }
  }
}
