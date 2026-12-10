import { AccessDeniedError } from '@/shared/domain/errors/domain.error';

export interface VisiblePoint {
  id: string;
  businessUnitId: string;
}

export interface ScopeRequest {
  businessUnitIds?: string[];
  stockPointIds?: string[];
}

export interface ScopeActor {
  /** Super Admin ou Consulta com "Ver todas as UN da Organização" */
  seesAllBusinessUnits: boolean;
  businessUnitId: string | null;
}

/**
 * Interseção dos pontos visíveis ao utilizador (já restritos à Organização, UN e pontos
 * atribuídos) com os filtros UN/ponto pedidos (UC-S12 "Visibilidade").
 *
 * - UN pedida fora do alcance do utilizador → acesso negado ("Todas as UN" só para quem as vê);
 * - pontos pedidos: mantêm-se apenas os visíveis; se nenhum for visível → acesso negado;
 * - sem filtros → todos os pontos visíveis.
 */
export function intersectScope(
  visible: VisiblePoint[],
  request: ScopeRequest,
  actor: ScopeActor,
): { stockPointIds: string[]; businessUnitIds: string[] } {
  let points = visible;
  const units = request.businessUnitIds?.length ? request.businessUnitIds : undefined;
  if (units) {
    if (!actor.seesAllBusinessUnits && units.some((u) => u !== actor.businessUnitId)) {
      throw new AccessDeniedError('Não tem acesso a esta Unidade de Negócio');
    }
    if (units.length > 1 && !actor.seesAllBusinessUnits) {
      throw new AccessDeniedError('Só pode consultar a sua Unidade de Negócio');
    }
    points = points.filter((p) => units.includes(p.businessUnitId));
  }
  const requested = request.stockPointIds?.length ? request.stockPointIds : undefined;
  if (requested) {
    points = points.filter((p) => requested.includes(p.id));
    if (!points.length) throw new AccessDeniedError('Não tem acesso a este Ponto de Stock');
  }
  return {
    stockPointIds: points.map((p) => p.id),
    businessUnitIds: [...new Set(points.map((p) => p.businessUnitId))],
  };
}
