import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { NotificationType, RECIPIENT_ROLES, RecipientSpec } from '@/shared/application/ports/notifier.port';
import { EmailContent } from '@/shared/infrastructure/mail/email-layout';
import { isOverdue } from '@/modules/transfers/domain/transfer-policy';
import { INotificationRepository, LotRow, NOTIFICATION_REPOSITORY, RecipientUser } from '../domain/notification-repository.interface';
import { groupByUser, isDue, localDateKey, localWeekKey, plural, startOfLocalDay } from '../domain/notification-schedule';
import { canAccessPoint, resolveRecipients } from '../domain/recipient-rules';
import { NotificationJob } from './notification.dtos';
import { DirectNotification, NotificationService } from './notification.service';

/** Hora local das tarefas (UC-S11: resumo diário às 08:00). */
const RUN_HOUR = 8;
/** Lotes expirados há no máximo N dias são notificados (recupera dias em que o servidor esteve parado). */
const EXPIRED_LOOKBACK_DAYS = 7;
/** Linhas por email de resumo. */
const MAX_EMAIL_ROWS = 40;

export interface JobResult {
  job: NotificationJob;
  notifications: number;
  users: number;
}

const fmtDate = (d: Date) => d.toISOString().slice(0, 10).split('-').reverse().join('/');
const fmtQty = (n: number) => new Intl.NumberFormat('pt-PT', { maximumFractionDigits: 3 }).format(n);

/**
 * Tarefas agendadas das notificações (UC-S11, 00-visao-geral 5 do fluxo). Verificação horária:
 * cada tarefa corre uma vez por dia (semana) a partir das 08:00 locais (APP_TIMEZONE).
 * Todas são idempotentes — a deduplicação usa as notificações já gravadas (tipo + entidade + data).
 */
@Injectable()
export class NotificationJobsService {
  private readonly logger = new Logger('NotificationJobs');
  private readonly timeZone: string;
  /** Última execução automática por tarefa (chave do dia/semana) — evita repetir a cada hora. */
  private readonly lastRun = new Map<NotificationJob, string>();
  private running = false;

  constructor(
    @Inject(NOTIFICATION_REPOSITORY) private readonly repo: INotificationRepository,
    private readonly notifications: NotificationService,
    config: ConfigService,
  ) {
    this.timeZone = config.get<string>('APP_TIMEZONE', 'Africa/Luanda');
  }

  @Cron('0 * * * *', { name: 'notification-jobs' })
  async hourly(now = new Date()): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const day = localDateKey(now, this.timeZone);
      const week = localWeekKey(now, this.timeZone);
      const plan: Array<[NotificationJob, string, boolean]> = [
        ['low-stock-digest', day, isDue(now, this.timeZone, RUN_HOUR)],
        ['lots-expired', day, isDue(now, this.timeZone, RUN_HOUR)],
        ['transit-overdue', day, isDue(now, this.timeZone, RUN_HOUR)],
        ['lots-expiring', week, isDue(now, this.timeZone, RUN_HOUR, 0)],
      ];
      for (const [job, key, due] of plan) {
        if (!due || this.lastRun.get(job) === key) continue;
        this.lastRun.set(job, key);
        await this.run(job, now).catch((error: unknown) =>
          this.logger.error(`Tarefa ${job} falhou`, error instanceof Error ? error.stack : String(error)),
        );
      }
    } finally {
      this.running = false;
    }
  }

  /** Execução de uma tarefa (também usada pelo disparo manual da Plataforma). */
  async run(job: NotificationJob, now = new Date()): Promise<JobResult> {
    const result = await (job === 'low-stock-digest'
      ? this.lowStockDigest(now)
      : job === 'lots-expiring'
        ? this.lotsExpiring(now)
        : job === 'lots-expired'
          ? this.lotsExpired()
          : this.transitOverdue(now));
    this.logger.log(`Tarefa ${job}: ${result.notifications} notificação(ões) para ${result.users} utilizador(es)`);
    return result;
  }

  // ─── Resumo diário de Stock Baixo (Gestores do ponto e Admin UN, 08:00) ─────

  async lowStockDigest(now: Date): Promise<JobResult> {
    const key = localDateKey(now, this.timeZone);
    const rows = await this.repo.openAlerts();
    const done = await this.repo.existingKeys('LOW_STOCK_DIGEST', [key]);
    const items: DirectNotification[] = [];
    for (const [organizationId, orgRows] of groupBy(rows, (r) => r.organizationId)) {
      const users = await this.repo.recipientCandidates(organizationId);
      const managers = users.filter((u) => RECIPIENT_ROLES.MANAGERS.some((r) => r === u.role));
      const byUser = groupByUser(orgRows, (r) => managers.filter((u) => canAccessPoint(u, r.stockPointId, r.businessUnitId)).map((u) => u.id));
      for (const user of managers) {
        const list = byUser.get(user.id);
        if (!list?.length || done.has(`${user.id}|${key}`)) continue;
        const out = list.filter((r) => r.level === 'OUT').length;
        const points = [...new Set(list.map((r) => r.stockPointName))];
        const title = `Resumo diário: ${plural(list.length, 'produto a repor', 'produtos a repor')}`;
        const body = `${plural(out, 'produto sem stock', 'produtos sem stock')} e ${plural(list.length - out, 'com stock baixo', 'com stock baixo')} em ${plural(points.length, 'ponto', 'pontos')} (${points.slice(0, 5).join(', ')}${points.length > 5 ? '…' : ''}).`;
        items.push(
          this.item(user, organizationId, 'LOW_STOCK_DIGEST', title, body, '/reposicao', { type: 'Digest', id: key }, 'LOW', {
            details: list.slice(0, MAX_EMAIL_ROWS).map((r) => [
              `${r.productName} (${r.sku})`,
              `${r.stockPointName} · stock ${fmtQty(r.quantity)} / mín. ${fmtQty(r.minStock)}${r.level === 'OUT' ? ' · SEM STOCK' : ''}`,
            ]),
            extra: list.length > MAX_EMAIL_ROWS ? `… e mais ${list.length - MAX_EMAIL_ROWS} produto(s) na Reposição.` : undefined,
          }),
        );
      }
    }
    await this.notifications.deliver(items);
    return { job: 'low-stock-digest', notifications: items.length, users: new Set(items.map((i) => i.user.id)).size };
  }

  // ─── Lotes a expirar em 7 dias (Gestores do ponto; semanal, segunda 08:00) ──

  async lotsExpiring(now: Date): Promise<JobResult> {
    const key = localWeekKey(now, this.timeZone);
    const lots = await this.repo.lotsExpiringWithin(7);
    const done = await this.repo.existingKeys('LOTS_EXPIRING', [key]);
    const items: DirectNotification[] = [];
    for (const [organizationId, orgLots] of groupBy(lots, (l) => l.organizationId)) {
      const managers = await this.managers(organizationId);
      const byUser = groupByUser(orgLots, (l) => managers.filter((u) => canAccessPoint(u, l.stockPointId, l.businessUnitId)).map((u) => u.id));
      for (const user of managers) {
        const list = byUser.get(user.id);
        if (!list?.length || done.has(`${user.id}|${key}`)) continue;
        const title = `${plural(list.length, 'lote expira', 'lotes expiram')} nos próximos 7 dias`;
        const body = 'Transfira para pontos com maior consumo, marque em promoção ou abata antes de expirarem.';
        items.push(
          this.item(user, organizationId, 'LOTS_EXPIRING', title, body, '/validades?tab=EXPIRING_7', { type: 'Digest', id: key }, 'NORMAL', {
            details: lotDetails(list),
            extra: list.length > MAX_EMAIL_ROWS ? `… e mais ${list.length - MAX_EMAIL_ROWS} lote(s) em Validades.` : undefined,
          }),
        );
      }
    }
    await this.notifications.deliver(items);
    return { job: 'lots-expiring', notifications: items.length, users: new Set(items.map((i) => i.user.id)).size };
  }

  // ─── Lote expirado com stock (Gestores do ponto e Admin UN; uma vez por lote) ─

  async lotsExpired(): Promise<JobResult> {
    const lots = await this.repo.lotsExpiredSince(EXPIRED_LOOKBACK_DAYS);
    const done = await this.repo.existingKeys('LOT_EXPIRED', lots.map((l) => l.id));
    const items: DirectNotification[] = [];
    for (const [organizationId, orgLots] of groupBy(lots, (l) => l.organizationId)) {
      const managers = await this.managers(organizationId);
      const byUser = groupByUser(orgLots, (l) =>
        managers.filter((u) => canAccessPoint(u, l.stockPointId, l.businessUnitId) && !done.has(`${u.id}|${l.id}`)).map((u) => u.id),
      );
      for (const user of managers) {
        const list = byUser.get(user.id);
        if (!list?.length) continue;
        // Uma notificação por lote no sistema; um único email com todos os lotes do utilizador.
        list.forEach((lot, idx) => {
          const n = this.item(
            user,
            organizationId,
            'LOT_EXPIRED',
            `Lote expirado com stock: ${lot.productName} (lote ${lot.lotNumber})`,
            `${fmtQty(lot.quantity)} unidade(s) no ponto ${lot.stockPointName}, validade ${fmtDate(lot.expiryDate)}. O lote não pode ser expedido: abata-o (ajuste "Produto Expirado") ou devolva-o ao fornecedor.`,
            `/validades?tab=EXPIRED&pointId=${lot.stockPointId}`,
            { type: 'StockLot', id: lot.id },
            'HIGH',
            { details: lotDetails(list) },
          );
          if (idx > 0) n.email = null;
          else if (n.email && list.length > 1) n.email.title = `${plural(list.length, 'lote expirado', 'lotes expirados')} com stock`;
          items.push(n);
        });
      }
    }
    await this.notifications.deliver(items);
    return { job: 'lots-expired', notifications: items.length, users: new Set(items.map((i) => i.user.id)).size };
  }

  // ─── Remessas em trânsito há mais de N dias (origem, destino e Admin UN; diário) ─

  async transitOverdue(now: Date): Promise<JobResult> {
    const since = startOfLocalDay(now, this.timeZone);
    const overdue = (await this.repo.shippedTransfers()).filter((t) => isOverdue('SHIPPED', t.shippedAt, t.expectedArrivalDate, t.transitAlertDays, now));
    const done = await this.repo.existingKeys('TRANSFER_IN_TRANSIT_OVERDUE', overdue.map((t) => t.id), since);
    const items: DirectNotification[] = [];
    for (const [organizationId, transfers] of groupBy(overdue, (t) => t.organizationId)) {
      const users = await this.repo.recipientCandidates(organizationId);
      const pointUnits = new Map<string, string>();
      for (const t of transfers) {
        pointUnits.set(t.originStockPointId, t.originBusinessUnitId);
        pointUnits.set(t.destinationStockPointId, t.destinationBusinessUnitId);
      }
      for (const t of transfers) {
        const spec: RecipientSpec = {
          stockPoints: { ids: [t.originStockPointId, t.destinationStockPointId], roles: RECIPIENT_ROLES.MANAGERS },
          businessUnitAdmins: [t.originBusinessUnitId, t.destinationBusinessUnitId],
        };
        const ids = new Set(resolveRecipients(spec, users, pointUnits).filter((id) => !done.has(`${id}|${t.id}`)));
        const days = t.shippedAt ? Math.floor((now.getTime() - t.shippedAt.getTime()) / 86_400_000) : 0;
        const number = t.number ?? 'sem número';
        for (const user of users.filter((u) => ids.has(u.id))) {
          items.push(
            this.item(
              user,
              organizationId,
              'TRANSFER_IN_TRANSIT_OVERDUE',
              `Remessa ${number} em trânsito há ${plural(days, 'dia', 'dias')}`,
              `A remessa de ${t.originName} para ${t.destinationName} foi expedida a ${t.shippedAt ? fmtDate(t.shippedAt) : '—'} e ainda não foi recebida (limite: ${t.transitAlertDays} dias${t.expectedArrivalDate ? `, chegada prevista ${fmtDate(t.expectedArrivalDate)}` : ''}).`,
              `/remessas/${t.id}`,
              { type: 'Transfer', id: t.id },
              'HIGH',
              { details: [['Remessa', number], ['Origem', t.originName], ['Destino', t.destinationName]] },
            ),
          );
        }
      }
    }
    await this.notifications.deliver(items);
    return { job: 'transit-overdue', notifications: items.length, users: new Set(items.map((i) => i.user.id)).size };
  }

  // ─── Auxiliares ────────────────────────────────────────────────────────────

  private async managers(organizationId: string): Promise<RecipientUser[]> {
    return (await this.repo.recipientCandidates(organizationId)).filter((u) => RECIPIENT_ROLES.MANAGERS.some((r) => r === u.role));
  }

  private item(
    user: RecipientUser,
    organizationId: string,
    type: NotificationType,
    title: string,
    body: string,
    link: string,
    entity: { type: string; id: string },
    priority: DirectNotification['priority'],
    email: { details?: Array<[string, string]>; extra?: string },
  ): DirectNotification {
    const content: EmailContent = {
      title,
      preheader: body,
      greeting: `Olá ${user.name},`,
      paragraphs: [body, ...(email.extra ? [email.extra] : [])],
      details: email.details,
      action: { label: 'Abrir no StockMan', url: this.notifications.absolute(link) },
    };
    return { user, organizationId, type, title, body, link, entity, priority, email: content };
  }
}

function groupBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const r of rows) map.set(key(r), [...(map.get(key(r)) ?? []), r]);
  return map;
}

function lotDetails(list: LotRow[]): Array<[string, string]> {
  return list
    .slice(0, MAX_EMAIL_ROWS)
    .map((l) => [`${l.productName} · lote ${l.lotNumber}`, `${l.stockPointName} · ${fmtQty(l.quantity)} un. · validade ${fmtDate(l.expiryDate)}`]);
}
