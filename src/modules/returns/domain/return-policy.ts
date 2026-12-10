import { AuthContext, Role } from '@/shared/domain/auth-context';

/**
 * UC-T10 — Registar Devoluções. Regras puras (sem base de dados) da devolução a fornecedor
 * e do retorno ao ponto de origem de uma remessa.
 */

// ─── Devolução a Fornecedor ─────────────────────────────────────────────────

export const SUPPLIER_RETURN_STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SHIPPED', 'REJECTED', 'CANCELLED'] as const;
export type SupplierReturnStatus = (typeof SUPPLIER_RETURN_STATUSES)[number];

/** Passo 2 — motivo (Defeito, Validade, Excesso, Erro de fornecimento, Outro). */
export const SUPPLIER_RETURN_REASONS = ['DEFECT', 'EXPIRY', 'EXCESS', 'SUPPLY_ERROR', 'OTHER'] as const;
export type SupplierReturnReason = (typeof SUPPLIER_RETURN_REASONS)[number];

/** Passo 7 — resolução com o fornecedor (informativa). */
export const SUPPLIER_RETURN_RESOLUTIONS = ['CREDIT_NOTE', 'REPLACEMENT', 'NO_COMPENSATION'] as const;
export type SupplierReturnResolution = (typeof SUPPLIER_RETURN_RESOLUTIONS)[number];

export const SUPPLIER_RETURN_TABS = {
  ALL: [...SUPPLIER_RETURN_STATUSES],
  DRAFT: ['DRAFT'],
  PENDING_APPROVAL: ['PENDING_APPROVAL'],
  APPROVED: ['APPROVED'],
  SHIPPED: ['SHIPPED'],
  CANCELLED: ['CANCELLED', 'REJECTED'],
} as const satisfies Record<string, readonly SupplierReturnStatus[]>;
export type SupplierReturnTab = keyof typeof SUPPLIER_RETURN_TABS;

/** Devoluções que contam para o limite de quantidade (as canceladas/rejeitadas não contam). */
export const COUNTING_STATUSES: readonly SupplierReturnStatus[] = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SHIPPED'];
/** Antes da saída física (pode ser cancelada). */
export const CANCELLABLE_RETURN_STATUSES: readonly SupplierReturnStatus[] = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'];

export type SupplierReturnAction = 'EDIT' | 'SUBMIT' | 'APPROVE' | 'REJECT' | 'SHIP' | 'CANCEL' | 'RESOLVE' | 'PRINT';

const MANAGERS: readonly Role[] = ['SUPER_ADMIN', 'BU_ADMIN', 'STOCK_MANAGER'];
const OPERATORS: readonly Role[] = [...MANAGERS, 'WAREHOUSE_OPERATOR'];

export function isReturnManager(actor: AuthContext): boolean {
  return MANAGERS.includes(actor.role);
}

export function isReturnOperator(actor: AuthContext): boolean {
  return OPERATORS.includes(actor.role);
}

/** Passo 5 — aprovador acima do limite: Admin da UN do ponto ou Super Admin de UN. */
export function isReturnApprover(actor: AuthContext, businessUnitId: string): boolean {
  return actor.role === 'SUPER_ADMIN' || (actor.role === 'BU_ADMIN' && actor.businessUnitId === businessUnitId);
}

export interface SupplierReturnFacts {
  status: SupplierReturnStatus;
  createdById: string;
  businessUnitId: string;
}

/** Ações por estado e perfil (UC-T10 passos 1–7). */
export function supplierReturnActions(actor: AuthContext, r: SupplierReturnFacts, hasPointAccess: boolean): SupplierReturnAction[] {
  if (!hasPointAccess) return [];
  const manager = isReturnManager(actor);
  const actions: SupplierReturnAction[] = [];
  switch (r.status) {
    case 'DRAFT':
      if (manager) actions.push('EDIT', 'SUBMIT', 'CANCEL');
      break;
    case 'PENDING_APPROVAL':
      // Segregação de funções: quem criou não aprova a própria devolução.
      if (isReturnApprover(actor, r.businessUnitId) && r.createdById !== actor.userId) actions.push('APPROVE', 'REJECT');
      if (manager) actions.push('CANCEL');
      break;
    case 'APPROVED':
      if (isReturnOperator(actor)) actions.push('SHIP');
      if (manager) actions.push('CANCEL');
      break;
    case 'SHIPPED':
      if (manager) actions.push('RESOLVE');
      actions.push('PRINT');
      break;
    default:
      break;
  }
  return actions;
}

/** Motivo explícito quando a ação falha por estado (422) e não por perfil (403). */
export const RETURN_STATUS_HINT: Record<SupplierReturnAction, string> = {
  EDIT: 'Só devoluções em rascunho podem ser editadas',
  SUBMIT: 'Só devoluções em rascunho podem ser submetidas',
  APPROVE: 'Só devoluções a aguardar aprovação podem ser aprovadas',
  REJECT: 'Só devoluções a aguardar aprovação podem ser rejeitadas',
  SHIP: 'Só devoluções aprovadas podem ser expedidas',
  CANCEL: 'Uma devolução já expedida não pode ser cancelada',
  RESOLVE: 'A resolução só pode ser registada depois da saída da mercadoria',
  PRINT: 'A Nota de Devolução só existe depois da saída da mercadoria',
};

/** A ação existe neste estado para algum perfil? (distingue 422 de 403). */
export function actionExistsInStatus(status: SupplierReturnStatus, action: SupplierReturnAction): boolean {
  const superAdmin: AuthContext = {
    userId: '__other__',
    email: '',
    name: '',
    role: 'SUPER_ADMIN',
    organizationId: 'org',
    businessUnitId: null,
    permissions: [],
    allStockPoints: true,
    stockPointIds: [],
  };
  return supplierReturnActions(superAdmin, { status, createdById: '__creator__', businessUnitId: 'bu' }, true).includes(action);
}

/** Passo 5 — acima do limite de valor da UN aguarda aprovação; caso contrário segue para expedição. */
export function submissionStatus(totalValue: number, approvalLimit: number): 'PENDING_APPROVAL' | 'APPROVED' {
  return totalValue > approvalLimit + 1e-9 ? 'PENDING_APPROVAL' : 'APPROVED';
}

export const r2 = (n: number) => Math.round(n * 100) / 100;
export const r3 = (n: number) => Math.round(n * 1000) / 1000;

export function returnTotal(lines: { quantity: number; unitCost: number }[]): number {
  return r2(lines.reduce((s, l) => s + l.quantity * l.unitCost, 0));
}

/** Passo 2 / critério "Limite de quantidade": recebido − já devolvido, nunca negativo. */
export function returnableQuantity(received: number, alreadyReturned: number): number {
  return Math.max(r3(received - alreadyReturned), 0);
}

export interface LimitExcess<K> {
  key: K;
  requested: number;
  returnable: number;
}

/**
 * Soma as quantidades pedidas por chave e devolve as que excedem o devolvível.
 * Chave ausente em `returnable` = 0 devolvível.
 */
export function exceedingLimits<K>(requested: { key: K; quantity: number }[], returnable: Map<K, number>): LimitExcess<K>[] {
  const totals = new Map<K, number>();
  for (const r of requested) totals.set(r.key, r3((totals.get(r.key) ?? 0) + r.quantity));
  const result: LimitExcess<K>[] = [];
  for (const [key, qty] of totals) {
    const limit = returnable.get(key) ?? 0;
    if (qty > limit + 1e-9) result.push({ key, requested: qty, returnable: limit });
  }
  return result;
}

export interface StockAvailability {
  quantity: number;
  reserved: number;
}

export interface StockExcess {
  productId: string;
  lotNumber: string | null;
  requested: number;
  available: number;
}

/**
 * Critério "Stock não negativo": a quantidade a devolver por produto não pode exceder o
 * disponível (físico − reservado) e, por lote, a quantidade do lote no ponto.
 */
export function stockExcesses(
  lines: { productId: string; lotNumber: string | null; quantity: number }[],
  balances: Map<string, StockAvailability>,
  lots: Map<string, number>,
): StockExcess[] {
  const byProduct = new Map<string, number>();
  const byLot = new Map<string, { productId: string; lotNumber: string; quantity: number }>();
  for (const l of lines) {
    byProduct.set(l.productId, r3((byProduct.get(l.productId) ?? 0) + l.quantity));
    if (l.lotNumber) {
      const k = lotKey(l.productId, l.lotNumber);
      const cur = byLot.get(k) ?? { productId: l.productId, lotNumber: l.lotNumber, quantity: 0 };
      cur.quantity = r3(cur.quantity + l.quantity);
      byLot.set(k, cur);
    }
  }
  const result: StockExcess[] = [];
  for (const [productId, qty] of byProduct) {
    const b = balances.get(productId);
    const available = b ? Math.max(r3(b.quantity - b.reserved), 0) : 0;
    if (qty > available + 1e-9) result.push({ productId, lotNumber: null, requested: qty, available });
  }
  for (const [k, l] of byLot) {
    const available = Math.max(lots.get(k) ?? 0, 0);
    if (l.quantity > available + 1e-9) result.push({ productId: l.productId, lotNumber: l.lotNumber, requested: l.quantity, available });
  }
  return result;
}

export function lotKey(productId: string, lotNumber: string | null | undefined): string {
  return `${productId}|${lotNumber ?? ''}`;
}

// ─── Retorno ao Ponto de Origem ─────────────────────────────────────────────

export const TRANSFER_RETURN_REASONS = ['DAMAGED', 'WRONG_SHIPMENT', 'REFUSED', 'OTHER'] as const;
export type TransferReturnReason = (typeof TRANSFER_RETURN_REASONS)[number];

/** Remessas de onde se pode devolver à origem (UC-T10 Retorno 1). */
export const RETURNABLE_TRANSFER_STATUSES = ['RECEIVED', 'RECEIVED_WITH_DISCREPANCIES', 'CLOSED'] as const;

/** Retornos que já contam para o limite (os cancelados/rejeitados não contam). */
export const COUNTING_TRANSFER_STATUSES = ['DRAFT', 'SUBMITTED', 'APPROVED', 'AWAITING_DESTINATION', 'SHIPPED', 'RECEIVED', 'RECEIVED_WITH_DISCREPANCIES', 'CLOSED'] as const;

export function canReturnTransfer(t: { status: string; type: string }): boolean {
  return t.type !== 'RETURN' && (RETURNABLE_TRANSFER_STATUSES as readonly string[]).includes(t.status);
}

/**
 * Retorno 3 — por omissão dispensa aprovação se o motivo for "Danificado" ou "Enviado por
 * engano" e a UN que devolve o permitir (returnAutoApproveTransfers).
 */
export function transferReturnAutoApproves(reason: TransferReturnReason, buAutoApprove: boolean): boolean {
  return buAutoApprove && (reason === 'DAMAGED' || reason === 'WRONG_SHIPMENT');
}

export interface ReceivedUnit {
  productId: string;
  lotNumber: string | null;
  receivedQty: number;
}

export interface PreviousReturnLine {
  productId: string;
  lotNumber: string | null;
  quantity: number;
}

/**
 * Retorno 2 — quantidade devolvível por produto/lote: recebido na remessa original menos o
 * que já consta de retornos não cancelados nem rejeitados.
 */
export function transferReturnable(received: ReceivedUnit[], previous: PreviousReturnLine[]): Map<string, number> {
  const receivedBy = new Map<string, number>();
  for (const r of received) {
    const k = lotKey(r.productId, r.lotNumber);
    receivedBy.set(k, r3((receivedBy.get(k) ?? 0) + Math.max(r.receivedQty, 0)));
  }
  const returnedBy = new Map<string, number>();
  for (const p of previous) {
    const k = lotKey(p.productId, p.lotNumber);
    returnedBy.set(k, r3((returnedBy.get(k) ?? 0) + p.quantity));
  }
  const result = new Map<string, number>();
  for (const [k, qty] of receivedBy) result.set(k, returnableQuantity(qty, returnedBy.get(k) ?? 0));
  return result;
}
