import { AuthContext, Role } from '@/shared/domain/auth-context';

/** UC-S11 Validades — filtros de estado da lista de lotes. */
export const EXPIRY_STATUSES = ['EXPIRED', 'EXPIRING', 'ALL'] as const;
export type ExpiryStatusFilter = (typeof EXPIRY_STATUSES)[number];

/** Classificação de um lote: expirado (validade antes de hoje), a expirar (dentro do alerta) ou ok. */
export type LotExpiryState = 'EXPIRED' | 'EXPIRING' | 'OK';

export const EXPIRY_SORTS = ['expiry', 'value', 'quantity', 'product'] as const;
export type ExpirySort = (typeof EXPIRY_SORTS)[number];

/** Janelas dos indicadores (UC-S11: "Lotes a expirar em 7 dias"; horizonte de 30 dias). */
export const EXPIRY_KPI_WINDOWS = { soon: 7, month: 30 } as const;

const MANAGERS: readonly Role[] = ['SUPER_ADMIN', 'BU_ADMIN', 'STOCK_MANAGER'];

/** UC-S11 Validades 4 — "Marcar como em promoção/remarcação": gestores com acesso ao ponto. */
export function canManageLots(actor: AuthContext): boolean {
  return MANAGERS.includes(actor.role);
}

/** Expirado (< 0 dias), a expirar (até aos dias de alerta, inclusive) ou ok. */
export function classifyExpiry(days: number, alertDays: number): LotExpiryState {
  if (days < 0) return 'EXPIRED';
  if (days <= alertDays) return 'EXPIRING';
  return 'OK';
}

/**
 * Janela de dias para expirar de um filtro (limites inclusivos). `max: 'PRODUCT'` usa os dias
 * de alerta de cada produto (expiryAlertDays) quando o pedido não indica `days`.
 */
export function expiryWindow(status: ExpiryStatusFilter, days?: number): { min?: number; max?: number | 'PRODUCT' } {
  switch (status) {
    case 'EXPIRED':
      return { max: -1 };
    case 'EXPIRING':
      return { min: 0, max: days ?? 'PRODUCT' };
    default:
      return {};
  }
}

/** Indica se um lote entra na janela (mesma regra aplicada em SQL). */
export function inWindow(daysLeft: number, alertDays: number, w: { min?: number; max?: number | 'PRODUCT' }): boolean {
  if (w.min !== undefined && daysLeft < w.min) return false;
  if (w.max !== undefined && daysLeft > (w.max === 'PRODUCT' ? alertDays : w.max)) return false;
  return true;
}
