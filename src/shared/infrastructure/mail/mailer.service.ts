import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { EmailStatus, Prisma } from '@prisma/client';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import nodemailer, { type Transporter } from 'nodemailer';
import { IMailer, MailMessage } from '@/shared/application/ports/mailer.port';
import { PrismaService } from '../database/prisma.service';

const MAX_ATTEMPTS = 5;
/** Marca da linha reservada por uma entrega em curso */
const SENDING = 'A enviar';

interface StoredAttachment {
  filename: string;
  contentType: string;
  base64: string;
}

@Injectable()
export class MailerService implements IMailer, OnModuleInit {
  private readonly logger = new Logger('Mailer');
  private transport: Transporter | null = null;
  private from = 'StockMan <no-reply@stockman.local>';
  private devDir = './var/mail';
  private sweeping = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    this.from = this.config.get<string>('MAIL_FROM', this.from);
    this.devDir = this.config.get<string>('MAIL_DEV_DIR', this.devDir);
    const host = this.config.get<string>('SMTP_HOST');
    if (!host) {
      this.logger.warn(`SMTP_HOST não definido: os emails são gravados em ${resolve(this.devDir)} (estado LOGGED)`);
      return;
    }
    const user = this.config.get<string>('SMTP_USER');
    this.transport = nodemailer.createTransport({
      host,
      port: this.config.get<number>('SMTP_PORT', 587),
      secure: this.config.get<boolean>('SMTP_SECURE', false),
      auth: user ? { user, pass: this.config.get<string>('SMTP_PASSWORD', '') } : undefined,
    });
  }

  /** Modo de desenvolvimento: sem servidor SMTP */
  get isDevMode(): boolean {
    return this.transport === null;
  }

  async send(message: MailMessage): Promise<void> {
    const recipients = [...new Set((Array.isArray(message.to) ? message.to : [message.to]).map((r) => r.trim().toLowerCase()).filter(Boolean))];
    const attachments: StoredAttachment[] | undefined = message.attachments?.map((a) => ({
      filename: a.filename,
      contentType: a.contentType,
      base64: a.content.toString('base64'),
    }));
    const ids: string[] = [];
    for (const to of recipients) {
      const row = await this.prisma.emailOutbox.create({
        data: {
          organizationId: message.organizationId ?? null,
          toAddress: to,
          subject: message.subject.slice(0, 250),
          template: message.template,
          html: message.html,
          text: message.text,
          attachments: attachments ? (attachments as unknown as Prisma.InputJsonValue) : Prisma.JsonNull,
        },
        select: { id: true },
      });
      ids.push(row.id);
    }
    // Entrega imediata em segundo plano: o pedido do utilizador não espera pelo SMTP.
    for (const id of ids) void this.deliver(id);
  }

  /** Reenvio das mensagens pendentes ou falhadas (com espera crescente entre tentativas). */
  @Cron(CronExpression.EVERY_MINUTE, { name: 'mail-outbox-retry' })
  async retryPending(): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const candidates = await this.prisma.emailOutbox.findMany({
        where: {
          status: { in: [EmailStatus.PENDING, EmailStatus.FAILED] },
          attempts: { lt: MAX_ATTEMPTS },
          createdAt: { lt: new Date(Date.now() - 60_000) },
        },
        orderBy: { createdAt: 'asc' },
        take: 50,
        select: { id: true, attempts: true, createdAt: true },
      });
      for (const c of candidates) {
        // 1, 2, 4, 8 minutos depois da criação
        const due = c.createdAt.getTime() + 60_000 * 2 ** Math.max(0, c.attempts - 1);
        if (c.attempts === 0 || Date.now() >= due) await this.deliver(c.id);
      }
    } finally {
      this.sweeping = false;
    }
  }

  private async deliver(id: string): Promise<void> {
    // Reserva a linha (evita entregas duplicadas entre a entrega imediata e o reenvio).
    const claimed = await this.prisma.emailOutbox.updateMany({
      where: {
        id,
        attempts: { lt: MAX_ATTEMPTS },
        OR: [
          { status: EmailStatus.FAILED },
          { status: EmailStatus.PENDING, lastError: null },
          // entrega interrompida (ex.: reinício do servidor a meio)
          { status: EmailStatus.PENDING, lastError: SENDING, createdAt: { lt: new Date(Date.now() - 15 * 60_000) } },
        ],
      },
      data: { attempts: { increment: 1 }, status: EmailStatus.PENDING, lastError: SENDING },
    });
    if (claimed.count === 0) return;
    const mail = await this.prisma.emailOutbox.findUnique({ where: { id } });
    if (!mail) return;
    const attachments = ((mail.attachments as unknown as StoredAttachment[] | null) ?? []).map((a) => ({
      filename: a.filename,
      contentType: a.contentType,
      content: Buffer.from(a.base64, 'base64'),
    }));
    try {
      if (this.transport) {
        await this.transport.sendMail({ from: this.from, to: mail.toAddress, subject: mail.subject, html: mail.html, text: mail.text, attachments });
        await this.prisma.emailOutbox.update({ where: { id }, data: { status: EmailStatus.SENT, sentAt: new Date(), lastError: null } });
      } else {
        const file = await this.writeDevCopy(mail.id, mail.template, mail.toAddress, mail.subject, mail.html, mail.text, attachments);
        await this.prisma.emailOutbox.update({ where: { id }, data: { status: EmailStatus.LOGGED, sentAt: new Date(), lastError: null } });
        this.logger.log(`[dev] Email "${mail.subject}" para ${mail.toAddress} → ${file}`);
      }
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      await this.prisma.emailOutbox.update({ where: { id }, data: { status: EmailStatus.FAILED, lastError: reason.slice(0, 500) } });
      this.logger.warn(`Falha ao enviar email ${id} para ${mail.toAddress}: ${reason}`);
    }
  }

  private async writeDevCopy(
    id: string,
    template: string,
    to: string,
    subject: string,
    html: string,
    text: string,
    attachments: Array<{ filename: string; content: Buffer }>,
  ): Promise<string> {
    const dir = resolve(this.devDir);
    await mkdir(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safeTo = to.replace(/[^a-z0-9@._-]/gi, '_');
    const base = `${stamp}_${template}_${safeTo}_${id.slice(0, 8)}`;
    const header = `<!-- Para: ${to}\n     Assunto: ${subject.replace(/--/g, '—')}\n\n${text.replace(/--/g, '—')}\n-->\n`;
    const file = join(dir, `${base}.html`);
    await writeFile(file, header + html, 'utf8');
    for (const a of attachments) await writeFile(join(dir, `${base}_${a.filename.replace(/[^a-z0-9._-]/gi, '_')}`), a.content);
    return file;
  }
}
