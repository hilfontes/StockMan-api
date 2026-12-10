import { EventEmitter } from 'node:events';

/**
 * Sinal em memória "produto passou a Sem Stock" (UC-S11 Notificações). Emitido por
 * ReplenishmentAlerts.sync DENTRO da transação do movimento: quem o ouve (módulo de
 * notificações) tem de confirmar na base de dados, depois do commit, que o alerta continua
 * Sem Stock — se a transação falhar, o alerta não existe ou não mudou e nada é notificado.
 */
class StockOutSignal extends EventEmitter {
  emitAlerts(organizationId: string, alertIds: string[]): void {
    if (alertIds.length) this.emit('stock-out', { organizationId, alertIds });
  }

  onAlerts(listener: (event: { organizationId: string; alertIds: string[] }) => void): () => void {
    this.on('stock-out', listener);
    return () => this.off('stock-out', listener);
  }
}

export const stockOutSignal = new StockOutSignal();
