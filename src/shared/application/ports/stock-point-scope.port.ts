import { AuthContext } from '@/shared/domain/auth-context';

export const STOCK_POINT_SCOPE = Symbol('IStockPointScope');

export interface StockPointScopeFilter {
  businessUnitId?: string;
  stockPointId?: string;
}

/**
 * Resolve os pontos de stock visíveis para o utilizador, já intersetados com o filtro de
 * contexto pedido (UN / ponto). Nunca devolve pontos de outra Organização.
 */
export interface IStockPointScope {
  resolve(actor: AuthContext, filter?: StockPointScopeFilter): Promise<string[]>;
}
