import { AuthContext, Role } from '@/shared/domain/auth-context';
import { AccessDeniedError, BusinessRuleViolationError, InvalidDataError } from '@/shared/domain/errors/domain.error';
import { StockVisibilitySettings, canSeeStockOfPoint } from '@/shared/domain/stock-visibility';

/**
 * Regras puras das Requisições Internas (UC-T09). Sem base de dados.
 *
 * Estados: Rascunho → Submetida → Em Análise → Atendida | Atendida Parcialmente | Recusada;
 * Cancelada pelo requisitante antes de ser atendida.
 */
export const REQUISITION_STATUSES = [
  'DRAFT',
  'SUBMITTED',
  'IN_ANALYSIS',
  'FULFILLED',
  'PARTIALLY_FULFILLED',
  'REFUSED',
  'CANCELLED',
] as const;
export type RequisitionStatus = (typeof REQUISITION_STATUSES)[number];

/** Separadores da lista: requisitante, fornecedor ou ambos. */
export const REQUISITION_TABS = ['MINE', 'TO_FULFIL', 'ALL'] as const;
export type RequisitionTab = (typeof REQUISITION_TABS)[number];

export type RequisitionAction =
  | 'EDIT'
  | 'DELETE'
  | 'SUBMIT'
  | 'CANCEL'
  | 'START_ANALYSIS'
  | 'FULFIL'
  | 'REFUSE'
  | 'CLOSE_BALANCE'
  | 'REDIRECT'
  | 'DUPLICATE';

/** Criar e acompanhar requisições (requisitante). */
export const REQUESTER_ROLES: readonly Role[] = ['SUPER_ADMIN', 'BU_ADMIN', 'STOCK_MANAGER', 'WAREHOUSE_OPERATOR'];
/** Analisar e atender (ponto fornecedor). */
export const SUPPLIER_ROLES: readonly Role[] = ['SUPER_ADMIN', 'BU_ADMIN', 'STOCK_MANAGER'];

const r3 = (n: number) => Math.round(n * 1000) / 1000;

export interface RequisitionLineQty {
  id: string;
  productId: string;
  requestedQty: number;
  fulfilledQty: number;
  closedQty: number;
}

export interface RequisitionFacts {
  status: RequisitionStatus;
  number: string | null;
  createdById: string;
  requestingStockPointId: string;
  supplyingStockPointId: string;
  balanceOpen: boolean;
  lines: RequisitionLineQty[];
}

export interface RequisitionViewer {
  actor: AuthContext;
  /** Todos os pontos acessíveis ao utilizador na Organização (sem filtro de contexto). */
  accessiblePointIds: ReadonlySet<string>;
}

/** Saldo de uma linha = pedida − atendida − anulada (nunca negativo). */
export function remainingOf(line: Pick<RequisitionLineQty, 'requestedQty' | 'fulfilledQty' | 'closedQty'>): number {
  return Math.max(0, r3(line.requestedQty - line.fulfilledQty - line.closedQty));
}

export function hasRemaining(lines: RequisitionLineQty[]): boolean {
  return lines.some((l) => remainingOf(l) > 0);
}

export function hasFulfilment(lines: RequisitionLineQty[]): boolean {
  return lines.some((l) => l.fulfilledQty > 0);
}

/** Pode receber (novo) atendimento: Submetida, Em Análise ou Atendida Parcialmente com saldo em aberto (A3). */
export function isOpenForFulfilment(r: Pick<RequisitionFacts, 'status' | 'balanceOpen' | 'lines'>): boolean {
  if (!hasRemaining(r.lines)) return false;
  return r.status === 'SUBMITTED' || r.status === 'IN_ANALYSIS' || (r.status === 'PARTIALLY_FULFILLED' && r.balanceOpen);
}

/** Há saldo por atender depois de um atendimento (A2/A3: fechar ou redirecionar o saldo). */
function hasOpenBalance(r: RequisitionFacts): boolean {
  if (!hasRemaining(r.lines) || !hasFulfilment(r.lines)) return false;
  return (r.status === 'PARTIALLY_FULFILLED' && r.balanceOpen) || r.status === 'IN_ANALYSIS';
}

export function sides(viewer: RequisitionViewer, r: Pick<RequisitionFacts, 'requestingStockPointId' | 'supplyingStockPointId'>) {
  const { actor, accessiblePointIds } = viewer;
  return {
    requester: REQUESTER_ROLES.includes(actor.role) && accessiblePointIds.has(r.requestingStockPointId),
    supplier: SUPPLIER_ROLES.includes(actor.role) && accessiblePointIds.has(r.supplyingStockPointId),
  };
}

/** Visível para quem tem acesso a um dos pontos; o rascunho só do lado requisitante. */
export function canSee(viewer: RequisitionViewer, r: Pick<RequisitionFacts, 'status' | 'requestingStockPointId' | 'supplyingStockPointId'>): boolean {
  if (viewer.accessiblePointIds.has(r.requestingStockPointId)) return true;
  return r.status !== 'DRAFT' && viewer.accessiblePointIds.has(r.supplyingStockPointId);
}

/** 2.2 — vê a quantidade em stock no ponto fornecedor (senão só Disponível/Indisponível). */
export function canSeeSupplyingStock(viewer: RequisitionViewer, supplying: { id: string } & StockVisibilitySettings): boolean {
  return canSeeStockOfPoint(viewer.actor, viewer.accessiblePointIds.has(supplying.id), supplying);
}

/** Ações disponíveis conforme estado, lado (requisitante/fornecedor) e perfil. */
export function availableActions(viewer: RequisitionViewer, r: RequisitionFacts): RequisitionAction[] {
  const { requester, supplier } = sides(viewer, r);
  const actions: RequisitionAction[] = [];
  const fulfilled = hasFulfilment(r.lines);

  switch (r.status) {
    case 'DRAFT':
      if (requester) {
        actions.push('EDIT', 'SUBMIT', 'CANCEL');
        if (!r.number) actions.push('DELETE');
      }
      break;
    case 'SUBMITTED':
    case 'IN_ANALYSIS':
      if (supplier) {
        if (r.status === 'SUBMITTED') actions.push('START_ANALYSIS');
        if (hasRemaining(r.lines)) actions.push('FULFIL');
        if (!fulfilled) actions.push('REFUSE');
      }
      // Cancelamento só antes de qualquer atendimento.
      if (requester && !fulfilled) actions.push('CANCEL');
      break;
    case 'PARTIALLY_FULFILLED':
      if (supplier && isOpenForFulfilment(r)) actions.push('FULFIL');
      break;
    default:
      break;
  }
  if (hasOpenBalance(r)) {
    if (supplier || requester) actions.push('CLOSE_BALANCE');
    if (requester) actions.push('REDIRECT');
  }
  if (requester && r.status !== 'DRAFT') actions.push('DUPLICATE');
  return actions;
}

const STATUS_HINT: Partial<Record<RequisitionAction, string>> = {
  EDIT: 'Só rascunhos podem ser editados',
  DELETE: 'Só rascunhos nunca submetidos podem ser eliminados',
  SUBMIT: 'Só rascunhos podem ser submetidos',
  CANCEL: 'A requisição só pode ser cancelada antes de ser atendida',
  START_ANALYSIS: 'Só requisições submetidas podem passar a Em Análise',
  FULFIL: 'A requisição não tem saldo por atender',
  REFUSE: 'Só requisições submetidas ou em análise, ainda sem atendimento, podem ser recusadas',
  CLOSE_BALANCE: 'A requisição não tem saldo em aberto',
  REDIRECT: 'A requisição não tem saldo em aberto para redirecionar',
  DUPLICATE: 'Rascunhos não podem ser duplicados',
};

/** Lança erro explícito quando a ação não é permitida (estado errado → 422; sem permissão → 403). */
export function assertAction(viewer: RequisitionViewer, r: RequisitionFacts, action: RequisitionAction): void {
  if (availableActions(viewer, r).includes(action)) return;
  const asAnyone = availableActions(
    {
      actor: { ...viewer.actor, role: 'SUPER_ADMIN', userId: '__other__' },
      accessiblePointIds: new Set([r.requestingStockPointId, r.supplyingStockPointId]),
    },
    r,
  );
  if (!asAnyone.includes(action)) {
    throw new BusinessRuleViolationError(STATUS_HINT[action] ?? 'Operação não permitida no estado atual', 'REQUISITION_INVALID_STATE');
  }
  const supplierAction = action === 'START_ANALYSIS' || action === 'FULFIL' || action === 'REFUSE';
  throw new AccessDeniedError(
    supplierAction
      ? 'Só o Gestor de Stock ou o Administrador com acesso ao ponto fornecedor pode analisar e atender esta requisição'
      : 'Não tem permissão para esta operação nesta requisição',
  );
}

// ─── Atendimento (passos 5–7, A3) ───────────────────────────────────────────

export interface FulfilmentPlan {
  /** Linhas da remessa a criar (só quantidades > 0). */
  transferLines: { lineId: string; productId: string; quantity: number }[];
  /** Novos valores por linha da requisição. */
  lineUpdates: { lineId: string; fulfilledQty: number; closedQty: number }[];
  status: 'FULFILLED' | 'PARTIALLY_FULFILLED';
  balanceOpen: boolean;
  /** true quando a requisição fica concluída (nada por atender). */
  closed: boolean;
}

/**
 * Valida as quantidades a atender (≤ saldo da linha e ≤ disponível no fornecedor) e calcula o
 * novo estado. Sem saldo → Atendida; com saldo → Atendida Parcialmente, com o saldo em aberto
 * (A3) ou anulado (closedQty) conforme a escolha do utilizador.
 */
export function planFulfilment(input: {
  lines: (RequisitionLineQty & { productName?: string })[];
  quantities: Map<string, number>;
  available: Map<string, number>;
  keepBalanceOpen: boolean;
}): FulfilmentPlan {
  for (const lineId of input.quantities.keys()) {
    if (!input.lines.some((l) => l.id === lineId)) throw new InvalidDataError('Linha inexistente nesta requisição');
  }
  const transferLines: FulfilmentPlan['transferLines'] = [];
  const after = input.lines.map((l) => {
    const qty = r3(input.quantities.get(l.id) ?? 0);
    const name = l.productName ?? 'Produto';
    if (qty < 0) throw new InvalidDataError(`"${name}": a quantidade a atender não pode ser negativa`);
    const remaining = remainingOf(l);
    if (qty > remaining + 1e-9) {
      throw new InvalidDataError(`"${name}": a quantidade a atender (${qty}) excede o saldo da linha (${remaining})`, 'REQUISITION_QTY_EXCEEDS_REMAINING');
    }
    const available = input.available.get(l.productId) ?? 0;
    if (qty > available + 1e-9) {
      throw new InvalidDataError(
        `"${name}": a quantidade a atender (${qty}) excede o disponível no ponto fornecedor (${Math.max(available, 0)})`,
        'REQUISITION_QTY_EXCEEDS_AVAILABLE',
      );
    }
    if (qty > 0) transferLines.push({ lineId: l.id, productId: l.productId, quantity: qty });
    return { ...l, fulfilledQty: r3(l.fulfilledQty + qty) };
  });
  if (!transferLines.length) throw new InvalidDataError('Indique a quantidade a atender em pelo menos uma linha');

  const pending = hasRemaining(after);
  const closeRest = pending && !input.keepBalanceOpen;
  const lineUpdates = after.map((l) => ({
    lineId: l.id,
    fulfilledQty: l.fulfilledQty,
    closedQty: closeRest ? r3(l.closedQty + remainingOf(l)) : l.closedQty,
  }));
  return {
    transferLines,
    lineUpdates,
    status: pending ? 'PARTIALLY_FULFILLED' : 'FULFILLED',
    balanceOpen: pending && input.keepBalanceOpen,
    closed: !pending || closeRest,
  };
}

/** A2/A3 — anula o saldo por atender (fecho do saldo ou redirecionamento para outro ponto). */
export function closeBalance(lines: RequisitionLineQty[]): { lineId: string; productId: string; closedQty: number; remaining: number }[] {
  return lines.map((l) => {
    const remaining = remainingOf(l);
    return { lineId: l.id, productId: l.productId, closedQty: r3(l.closedQty + remaining), remaining };
  });
}

/**
 * A4 / UC-T07 A1 — a remessa gerada foi cancelada (ou rejeitada): as suas quantidades deixam de
 * contar como atendidas. A soma por produto é retirada às linhas desse produto, por ordem.
 */
export function revertFulfilment(lines: RequisitionLineQty[], transferQtyByProduct: Map<string, number>): { lineId: string; fulfilledQty: number }[] {
  const left = new Map(transferQtyByProduct);
  return lines.map((l) => {
    const toRemove = Math.min(left.get(l.productId) ?? 0, l.fulfilledQty);
    if (toRemove > 0) left.set(l.productId, r3((left.get(l.productId) ?? 0) - toRemove));
    return { lineId: l.id, fulfilledQty: r3(l.fulfilledQty - toRemove) };
  });
}
