export const MAILER = Symbol('IMailer');

export interface MailAttachment {
  filename: string;
  contentType: string;
  content: Buffer;
}

export interface MailMessage {
  /** Um ou mais destinatários: cada um recebe uma cópia individual (uma linha na fila). */
  to: string | string[];
  subject: string;
  html: string;
  text: string;
  /** Identificador do modelo, para consulta da fila (ex.: PASSWORD_RESET, NOTIFICATION) */
  template: string;
  organizationId?: string | null;
  attachments?: MailAttachment[];
}

/**
 * Envio de email através da fila de saída (tabela email_outbox). `send` grava a mensagem e
 * tenta entregá-la logo; as falhas são reenviadas por uma tarefa agendada. Nunca lança erro
 * por falha de entrega — só por mensagem inválida. Sem SMTP configurado (desenvolvimento),
 * o email é gravado em disco (MAIL_DEV_DIR) com o estado LOGGED.
 */
export interface IMailer {
  send(message: MailMessage): Promise<void>;
}
