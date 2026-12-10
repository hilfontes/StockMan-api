import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Prisma, ReportSchedule } from '@prisma/client';
import { ISessionReader, SESSION_READER } from '@/modules/auth/application/ports/session.ports';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { IMailer, MAILER } from '@/shared/application/ports/mailer.port';
import { APP_URLS, AppUrls } from '@/shared/application/ports/org-structure.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { AccessDeniedError, EntityNotFoundError, InvalidDataError } from '@/shared/domain/errors/domain.error';
import { PrismaService } from '@/shared/infrastructure/database/prisma.service';
import { renderEmail } from '@/shared/infrastructure/mail/email-layout';
import { normalizeFilters, toRelativeFilters } from '../domain/report-filters';
import { formatDateTimePt, nextRunAt, todayIn } from '../domain/report-time';
import type { SaveScheduleDto } from './reports.dtos';
import { ReportsService, sanitizeFilterInput } from './reports.service';

const FORMAT_LABELS: Record<string, string> = { PDF: 'PDF', XLSX: 'Excel', CSV: 'CSV' };
const FREQUENCY_LABELS: Record<string, string> = { DAILY: 'Diário', WEEKLY: 'Semanal', MONTHLY: 'Mensal' };
const DUE_BATCH = 20;

export interface ScheduleRunOutcome {
  status: 'SUCCESS' | 'FAILED';
  rows: number;
  recipients: number;
  error?: string;
}

/**
 * UC-S12 A1 — Agendamento de relatórios: o ficheiro é gerado com a visibilidade do dono do
 * agendamento e enviado por email aos destinatários internos (utilizadores ativos da mesma
 * Organização). Uma tarefa periódica executa os agendamentos vencidos (nextRunAt ≤ agora).
 */
@Injectable()
export class ReportSchedulesService {
  private readonly logger = new Logger(ReportSchedulesService.name);
  private sweeping = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly reports: ReportsService,
    @Inject(SESSION_READER) private readonly sessions: ISessionReader,
    @Inject(MAILER) private readonly mailer: IMailer,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
    @Inject(APP_URLS) private readonly urls: AppUrls,
  ) {}

  private get timeZone(): string {
    return this.reports.timeZone;
  }

  // ─── Destinatários ─────────────────────────────────────────────────────────

  /** Utilizadores internos que o utilizador pode escolher como destinatários. */
  async recipients(actor: AuthContext) {
    const organizationId = AccessPolicy.organizationOf(actor);
    const where: Prisma.UserWhereInput = { organizationId, status: 'ACTIVE', role: { not: 'PLATFORM_ADMIN' } };
    if (!AccessPolicy.seesAllBusinessUnits(actor)) where.OR = [{ businessUnitId: actor.businessUnitId }, { businessUnitId: null }];
    const users = await this.prisma.user.findMany({
      where,
      select: { id: true, name: true, email: true, role: true, businessUnit: { select: { name: true } } },
      orderBy: { name: 'asc' },
    });
    return users.map((u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, businessUnitName: u.businessUnit?.name ?? null }));
  }

  private async validRecipients(actor: AuthContext, ids: string[]): Promise<string[]> {
    const allowed = new Set((await this.recipients(actor)).map((u) => u.id));
    const unique = [...new Set(ids)];
    if (!unique.length) throw new InvalidDataError('Escolha pelo menos um destinatário');
    if (unique.some((id) => !allowed.has(id))) throw new InvalidDataError('Destinatário inválido: escolha utilizadores ativos da sua Organização');
    return unique;
  }

  // ─── CRUD ──────────────────────────────────────────────────────────────────

  async list(actor: AuthContext) {
    const organizationId = AccessPolicy.organizationOf(actor);
    const schedules = await this.prisma.reportSchedule.findMany({
      where: { organizationId, ...(AccessPolicy.isSuperAdmin(actor) ? {} : { userId: actor.userId }) },
      include: { user: { select: { name: true } } },
      orderBy: [{ active: 'desc' }, { nextRunAt: 'asc' }, { name: 'asc' }],
    });
    const recipientIds = [...new Set(schedules.flatMap((s) => s.recipientIds))];
    const users = await this.prisma.user.findMany({ where: { id: { in: recipientIds }, organizationId }, select: { id: true, name: true } });
    const names = new Map(users.map((u) => [u.id, u.name]));
    const titles = new Map(this.reports.definitions().map((d) => [d.key, d.title]));
    return schedules.map((s) => ({
      id: s.id,
      reportKey: s.reportKey,
      reportTitle: titles.get(s.reportKey) ?? s.reportKey,
      name: s.name,
      filters: s.filters,
      format: s.format,
      frequency: s.frequency,
      dayOfWeek: s.dayOfWeek,
      dayOfMonth: s.dayOfMonth,
      hour: s.hour,
      recipientIds: s.recipientIds,
      recipients: s.recipientIds.map((id) => ({ id, name: names.get(id) ?? '—' })),
      active: s.active,
      nextRunAt: s.nextRunAt,
      lastRunAt: s.lastRunAt,
      lastStatus: s.lastStatus,
      lastError: s.lastError,
      own: s.userId === actor.userId,
      ownerName: s.user.name,
      timeZone: this.timeZone,
    }));
  }

  private timing(dto: Pick<SaveScheduleDto, 'frequency' | 'dayOfWeek' | 'dayOfMonth' | 'hour'>) {
    if (dto.frequency === 'WEEKLY' && !dto.dayOfWeek) throw new InvalidDataError('Escolha o dia da semana');
    if (dto.frequency === 'MONTHLY' && !dto.dayOfMonth) throw new InvalidDataError('Escolha o dia do mês (1 a 28)');
    return {
      frequency: dto.frequency,
      hour: dto.hour,
      dayOfWeek: dto.frequency === 'WEEKLY' ? (dto.dayOfWeek ?? null) : null,
      dayOfMonth: dto.frequency === 'MONTHLY' ? (dto.dayOfMonth ?? null) : null,
    };
  }

  /** Filtros guardados com período relativo ("últimos N dias") e sem data fixa (relativa à execução). */
  private async scheduleFilters(actor: AuthContext, reportKey: string, input: unknown): Promise<Prisma.InputJsonValue> {
    const clean = await this.reports.validateStoredFilters(actor, reportKey, input);
    const def = this.reports.definitionFor(actor, reportKey);
    const normalized = normalizeFilters(def, clean, todayIn(this.timeZone));
    const withPeriod = clean.from || clean.to ? { ...clean, from: normalized.from, to: normalized.to } : clean;
    return sanitizeFilterInput(toRelativeFilters(withPeriod)) as Prisma.InputJsonValue;
  }

  async create(actor: AuthContext, dto: SaveScheduleDto) {
    const organizationId = AccessPolicy.organizationOf(actor);
    const filters = await this.scheduleFilters(actor, dto.reportKey, dto.filters);
    const timing = this.timing(dto);
    const recipientIds = await this.validRecipients(actor, dto.recipientIds);
    const active = dto.active ?? true;
    const schedule = await this.prisma.reportSchedule.create({
      data: {
        organizationId,
        userId: actor.userId,
        reportKey: dto.reportKey,
        name: dto.name.trim(),
        filters,
        format: dto.format,
        ...timing,
        recipientIds,
        active,
        nextRunAt: active ? nextRunAt(timing, new Date(), this.timeZone) : null,
      },
    });
    return { id: schedule.id, nextRunAt: schedule.nextRunAt };
  }

  private async editable(actor: AuthContext, id: string): Promise<ReportSchedule> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const schedule = await this.prisma.reportSchedule.findFirst({ where: { id, organizationId } });
    if (!schedule) throw new EntityNotFoundError('Agendamento', id);
    if (schedule.userId !== actor.userId && !AccessPolicy.isSuperAdmin(actor)) throw new EntityNotFoundError('Agendamento', id);
    return schedule;
  }

  async update(actor: AuthContext, id: string, dto: SaveScheduleDto) {
    const current = await this.editable(actor, id);
    if (current.userId !== actor.userId) throw new AccessDeniedError('Só o dono pode alterar o agendamento (pode ativá-lo, desativá-lo ou eliminá-lo)');
    if (current.reportKey !== dto.reportKey) throw new InvalidDataError('O agendamento pertence a outro relatório');
    const filters = await this.scheduleFilters(actor, dto.reportKey, dto.filters);
    const timing = this.timing(dto);
    const recipientIds = await this.validRecipients(actor, dto.recipientIds);
    const active = dto.active ?? current.active;
    const updated = await this.prisma.reportSchedule.update({
      where: { id },
      data: {
        name: dto.name.trim(),
        filters,
        format: dto.format,
        ...timing,
        recipientIds,
        active,
        nextRunAt: active ? nextRunAt(timing, new Date(), this.timeZone) : null,
      },
    });
    return { id, nextRunAt: updated.nextRunAt };
  }

  async setActive(actor: AuthContext, id: string, active: boolean) {
    const s = await this.editable(actor, id);
    const updated = await this.prisma.reportSchedule.update({
      where: { id },
      data: { active, nextRunAt: active ? nextRunAt(s, new Date(), this.timeZone) : null },
    });
    return { id, active, nextRunAt: updated.nextRunAt };
  }

  async remove(actor: AuthContext, id: string): Promise<void> {
    await this.editable(actor, id);
    await this.prisma.reportSchedule.delete({ where: { id } });
  }

  /** "Executar agora": gera e envia de imediato (não altera a próxima execução). */
  async runNow(actor: AuthContext, id: string): Promise<ScheduleRunOutcome> {
    const schedule = await this.editable(actor, id);
    return this.execute(schedule, actor.userId);
  }

  // ─── Execução ──────────────────────────────────────────────────────────────

  /** Tarefa periódica: executa os agendamentos ativos vencidos. */
  @Cron('*/5 * * * *', { name: 'report-schedules' })
  async processDue(now = new Date()): Promise<number> {
    if (this.sweeping) return 0;
    this.sweeping = true;
    let processed = 0;
    try {
      const due = await this.prisma.reportSchedule.findMany({
        where: { active: true, nextRunAt: { lte: now } },
        orderBy: { nextRunAt: 'asc' },
        take: DUE_BATCH,
      });
      for (const s of due) {
        // Reserva: avança a próxima execução antes de gerar (evita envios duplicados entre instâncias).
        const next = nextRunAt(s, now, this.timeZone);
        const claimed = await this.prisma.reportSchedule.updateMany({
          where: { id: s.id, active: true, nextRunAt: s.nextRunAt },
          data: { nextRunAt: next },
        });
        if (!claimed.count) continue;
        await this.execute(s, null);
        processed++;
      }
    } catch (error) {
      this.logger.error(`Falha ao processar agendamentos de relatórios: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.sweeping = false;
    }
    return processed;
  }

  private async execute(schedule: ReportSchedule, triggeredBy: string | null): Promise<ScheduleRunOutcome> {
    let outcome: ScheduleRunOutcome;
    try {
      const owner = await this.sessions.loadAuthContext(schedule.userId);
      if (!owner || owner.organizationId !== schedule.organizationId) throw new AccessDeniedError('O dono do agendamento está inativo ou sem acesso');
      const recipients = await this.prisma.user.findMany({
        where: { id: { in: schedule.recipientIds }, organizationId: schedule.organizationId, status: 'ACTIVE', role: { not: 'PLATFORM_ADMIN' } },
        select: { email: true },
      });
      if (!recipients.length) throw new InvalidDataError('Sem destinatários ativos');

      const execution = await this.reports.execute(owner, schedule.reportKey, schedule.filters, 'export');
      const file = await this.reports.toFile(execution, schedule.format);
      const periodLine = execution.meta.lines.find((l) => l.label === 'Período' || l.label === 'Data');
      const { html, text } = renderEmail({
        title: execution.definition.title,
        preheader: `${schedule.name} — relatório agendado`,
        paragraphs: [
          `Segue em anexo o relatório agendado "${schedule.name}" (${FREQUENCY_LABELS[schedule.frequency] ?? schedule.frequency}, ${FORMAT_LABELS[schedule.format]}).`,
          ...(execution.truncated ? [execution.result.notes?.[0] ?? ''] : []),
        ],
        details: [
          ['Relatório', execution.definition.title],
          ['Unidade de Negócio', execution.meta.businessUnits],
          ...(periodLine ? ([[periodLine.label, periodLine.value]] as Array<[string, string]>) : []),
          ['Linhas', String(file.rows)],
          ['Gerado em', formatDateTimePt(new Date(), this.timeZone)],
          ['Agendado por', owner.name],
        ],
        action: { label: 'Abrir no StockMan', url: `${this.urls.frontendUrl.replace(/\/$/, '')}/relatorios/${schedule.reportKey}` },
        footer: 'Recebeu este email porque foi indicado como destinatário de um relatório agendado no StockMan.',
      });
      await this.mailer.send({
        to: recipients.map((r) => r.email),
        subject: `StockMan — ${schedule.name}`,
        html,
        text,
        template: 'REPORT_SCHEDULE',
        organizationId: schedule.organizationId,
        attachments: [{ filename: file.fileName, contentType: file.contentType, content: file.data }],
      });
      await this.audit.record({
        organizationId: schedule.organizationId,
        userId: triggeredBy ?? schedule.userId,
        action: 'REPORT_EXPORTED',
        entityType: 'Report',
        entityId: schedule.reportKey,
        details: {
          filters: execution.filters,
          format: schedule.format,
          rows: file.rows,
          scheduleId: schedule.id,
          recipients: recipients.length,
          trigger: triggeredBy ? 'RUN_NOW' : 'SCHEDULE',
        },
      });
      outcome = { status: 'SUCCESS', rows: file.rows, recipients: recipients.length };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Agendamento ${schedule.id} falhou: ${message}`);
      outcome = { status: 'FAILED', rows: 0, recipients: 0, error: message };
    }
    await this.prisma.reportSchedule.update({
      where: { id: schedule.id },
      data: { lastRunAt: new Date(), lastStatus: outcome.status, lastError: outcome.error?.slice(0, 500) ?? null },
    });
    return outcome;
  }
}
