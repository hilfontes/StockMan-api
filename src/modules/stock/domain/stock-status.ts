/**
 * Regras de cálculo do estado do stock (UC-S06 "Regras de Cálculo do Estado",
 * UC-S07 "Dias Restantes", visão geral 6.3).
 */
export const STOCK_STATUSES = ['OUT', 'LOW', 'EXCESS', 'WATCH', 'OK'] as const;
export type StockStatus = (typeof STOCK_STATUSES)[number];

/** Separadores rápidos com contador. */
export const STOCK_TABS = ['ALL', 'LOW', 'OUT', 'EXCESS', 'EXPIRING'] as const;
export type StockTab = (typeof STOCK_TABS)[number];

/** Cobertura acima da qual o produto é considerado em excesso (parâmetro configurável no futuro). */
export const EXCESS_COVERAGE_DAYS = 45;
/** Cobertura até à qual o produto fica "Em Observação". */
export const WATCH_COVERAGE_DAYS = 3;
/** Janela de cálculo do consumo médio diário. */
export const CONSUMPTION_WINDOW_DAYS = 30;
/** KPI "A Expirar esta Semana". */
export const EXPIRY_KPI_DAYS = 7;

export function stockStatus(input: {
  quantity: number;
  minStock: number;
  maxStock: number | null;
  daysLeft: number | null;
}): StockStatus {
  const { quantity, minStock, maxStock, daysLeft } = input;
  if (quantity <= 0) return 'OUT';
  if (quantity <= minStock) return 'LOW';
  if ((maxStock !== null && quantity > maxStock) || (daysLeft !== null && daysLeft > EXCESS_COVERAGE_DAYS)) return 'EXCESS';
  if (daysLeft !== null && daysLeft <= WATCH_COVERAGE_DAYS) return 'WATCH';
  return 'OK';
}

/** UC-S07 A2 — quantidade sugerida = Máximo − (Stock + A Receber); sem máximo usa 2× o mínimo. */
export function suggestedReplenishment(input: {
  quantity: number;
  incoming: number;
  minStock: number;
  maxStock: number | null;
}): number {
  const target = input.maxStock ?? input.minStock * 2;
  return Math.max(0, target - (input.quantity + input.incoming));
}
