import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { INotifier, NOTIFIER, RECIPIENT_ROLES } from '@/shared/application/ports/notifier.port';
import { stockOutSignal } from '@/shared/infrastructure/stock/stock-out-signal';
import { INotificationRepository, NOTIFICATION_REPOSITORY, StockOutAlertRow } from '../domain/notification-repository.interface';
import { plural } from '../domain/notification-schedule';

/** Verificações depois do sinal: a transação do movimento pode ainda não ter terminado. */
const CHECK_DELAYS_MS = [1_500, 10_000, 60_000];

/**
 * UC-S11 — "Produto passa a Sem Stock": gestores do ponto, no sistema (imediato) + email.
 * O sinal chega de dentro da transação do movimento; só se notifica depois de confirmar na base
 * de dados (já com o commit feito) que o alerta existe, está aberto e continua Sem Stock.
 * Uma notificação por ponto e movimento (vários produtos esgotados de uma vez ficam juntos).
 */
@Injectable()
export class StockOutListener implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('StockOutNotifications');
  private unsubscribe: (() => void) | null = null;
  private readonly timers = new Set<NodeJS.Timeout>();

  constructor(
    @Inject(NOTIFICATION_REPOSITORY) private readonly repo: INotificationRepository,
    @Inject(NOTIFIER) private readonly notifier: INotifier,
  ) {}

  onModuleInit(): void {
    this.unsubscribe = stockOutSignal.onAlerts(({ alertIds }) => this.schedule(alertIds, 0));
  }

  onModuleDestroy(): void {
    this.unsubscribe?.();
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  private schedule(alertIds: string[], attempt: number): void {
    const delay = CHECK_DELAYS_MS[attempt];
    if (delay === undefined || !alertIds.length) return;
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      this.check(alertIds)
        .then((pending) => this.schedule(pending, attempt + 1))
        .catch((error: unknown) => this.logger.error('Falha ao verificar alertas Sem Stock', error instanceof Error ? error.stack : String(error)));
    }, delay);
    timer.unref?.();
    this.timers.add(timer);
  }

  /** Notifica os alertas confirmados; devolve os que ainda não estão visíveis (para nova verificação). */
  async check(alertIds: string[]): Promise<string[]> {
    const rows = await this.repo.stockOutAlerts(alertIds);
    const confirmed = rows.filter((r) => r.level === 'OUT' && r.status !== 'CLOSED');
    const seen = new Set(rows.map((r) => r.id));
    // Alertas ainda invisíveis (transação a decorrer) ou ainda LOW numa atualização por confirmar.
    const pending = alertIds.filter((id) => !seen.has(id) || rows.some((r) => r.id === id && r.level !== 'OUT' && r.status !== 'CLOSED'));

    const byPoint = new Map<string, StockOutAlertRow[]>();
    for (const r of confirmed) byPoint.set(r.stockPointId, [...(byPoint.get(r.stockPointId) ?? []), r]);
    for (const [pointId, alerts] of byPoint) await this.notifyPoint(pointId, alerts);
    return pending;
  }

  private async notifyPoint(pointId: string, alerts: StockOutAlertRow[]): Promise<void> {
    const first = alerts[0]!;
    const single = alerts.length === 1;
    const names = alerts.map((a) => `${a.productName} (${a.sku})`);
    await this.notifier.notify({
      organizationId: first.organizationId,
      type: 'STOCK_OUT',
      recipients: { stockPoints: { ids: [pointId], roles: RECIPIENT_ROLES.MANAGERS } },
      title: single
        ? `Sem stock: ${first.productName} em ${first.stockPointName}`
        : `${plural(alerts.length, 'produto', 'produtos')} sem stock em ${first.stockPointName}`,
      body: single
        ? `O produto ${names[0]} esgotou no ponto ${first.stockPointName}. Crie uma remessa, requisição ou encomenda a partir da Reposição.`
        : `Esgotaram no ponto ${first.stockPointName}: ${names.slice(0, 10).join(', ')}${alerts.length > 10 ? ` e mais ${alerts.length - 10}` : ''}.`,
      link: `/reposicao?level=OUT&ponto=${pointId}`,
      entity: single ? { type: 'ReplenishmentAlert', id: first.id } : { type: 'StockPoint', id: pointId },
      priority: 'HIGH',
      details: [['Ponto de stock', first.stockPointName], ['Produtos', names.slice(0, 10).join(', ')]],
    });
  }
}
