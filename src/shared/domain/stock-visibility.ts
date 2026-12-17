import { AuthContext } from './auth-context';

/** Parâmetros da UN do ponto que fornece (por omissão, ambos desligados). */
export interface StockVisibilitySettings {
  /** Gestores de Stock e Administradores de UN de outros pontos veem as quantidades. */
  requisitionStockVisible: boolean;
  /** Operadores de outros pontos veem as quantidades. */
  requisitionStockVisibleToOperators: boolean;
}

/**
 * UC-T09 2.2 — quantidades em stock de um ponto que pode fornecer (requisições e reposição):
 * o Super Admin vê sempre; quem tem acesso ao ponto também; os gestores e os operadores dos
 * outros pontos só quando a UN desse ponto o permite, com um parâmetro para cada perfil.
 */
export function canSeeStockOfPoint(actor: AuthContext, hasAccess: boolean, settings: StockVisibilitySettings | undefined): boolean {
  if (actor.role === 'SUPER_ADMIN' || hasAccess) return true;
  if (!settings) return false;
  if (actor.role === 'BU_ADMIN' || actor.role === 'STOCK_MANAGER') return settings.requisitionStockVisible;
  if (actor.role === 'WAREHOUSE_OPERATOR') return settings.requisitionStockVisibleToOperators;
  return false;
}
