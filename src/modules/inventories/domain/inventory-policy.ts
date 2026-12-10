import { AuthContext, Role } from '@/shared/domain/auth-context';

export const INVENTORY_STATUSES = ['DRAFT', 'COUNTING', 'REVIEW', 'PENDING_APPROVAL', 'REGULARIZED', 'CANCELLED'] as const;
export type InventoryStatus = (typeof INVENTORY_STATUSES)[number];

export const INVENTORY_TYPES = ['TOTAL', 'CATEGORY', 'LIST', 'CYCLIC'] as const;
export type InventoryType = (typeof INVENTORY_TYPES)[number];

export const UNCOUNTED_POLICIES = ['KEEP_SYSTEM', 'ZERO'] as const;
export type UncountedPolicy = (typeof UNCOUNTED_POLICIES)[number];

/** Regra 1 — estados em que o inventário está "aberto". */
export const OPEN_STATUSES: readonly InventoryStatus[] = ['DRAFT', 'COUNTING', 'REVIEW', 'PENDING_APPROVAL'];

export const INVENTORY_TABS = {
  ALL: [...INVENTORY_STATUSES],
  DRAFT: ['DRAFT'],
  COUNTING: ['COUNTING'],
  REVIEW: ['REVIEW'],
  PENDING_APPROVAL: ['PENDING_APPROVAL'],
  REGULARIZED: ['REGULARIZED'],
  CANCELLED: ['CANCELLED'],
} as const satisfies Record<string, readonly InventoryStatus[]>;
export type InventoryTab = keyof typeof INVENTORY_TABS;

export type InventoryAction =
  | 'EDIT'
  | 'START'
  | 'COUNT'
  | 'ADD_LINE'
  | 'CLOSE_COUNT'
  | 'RECOUNT'
  | 'REGULARIZE'
  | 'APPROVE'
  | 'RETURN'
  | 'CANCEL';

/** Estados do inventário (UC-S08 Estados, A2, A3). */
const TRANSITIONS: Record<InventoryStatus, readonly InventoryStatus[]> = {
  DRAFT: ['COUNTING', 'CANCELLED'],
  COUNTING: ['REVIEW', 'CANCELLED'],
  REVIEW: ['COUNTING', 'PENDING_APPROVAL', 'REGULARIZED', 'CANCELLED'],
  PENDING_APPROVAL: ['REVIEW', 'REGULARIZED', 'CANCELLED'],
  REGULARIZED: [],
  CANCELLED: [],
};

export function canTransition(from: InventoryStatus, to: InventoryStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

const MANAGERS: readonly Role[] = ['SUPER_ADMIN', 'BU_ADMIN', 'STOCK_MANAGER'];
/** Perfis que podem ser contadores (matriz de permissões: "Inventário (contar)"). */
export const COUNTER_ROLES: readonly Role[] = [...MANAGERS, 'WAREHOUSE_OPERATOR'];

/** Abrir, validar e regularizar (Gestor de Stock, Admin UN, Super Admin). */
export function isInventoryManager(actor: AuthContext): boolean {
  return MANAGERS.includes(actor.role);
}

/** UC-S08 5 — contar: gestores sempre; operadores se não houver contadores atribuídos ou se estiverem atribuídos. */
export function canCount(actor: AuthContext, counterIds: readonly string[]): boolean {
  if (isInventoryManager(actor)) return true;
  if (actor.role !== 'WAREHOUSE_OPERATOR') return false;
  return counterIds.length === 0 || counterIds.includes(actor.userId);
}

/** A2 — aprovador: Admin da UN do inventário ou Super Admin. */
export function isApprover(actor: AuthContext, businessUnitId: string): boolean {
  return actor.role === 'SUPER_ADMIN' || (actor.role === 'BU_ADMIN' && actor.businessUnitId === businessUnitId);
}

export interface InventoryAccessState {
  status: InventoryStatus;
  businessUnitId: string;
  counterIds: readonly string[];
  /** Utilizadores que registaram contagens em alguma linha. */
  countedByIds: readonly string[];
}

/**
 * Regra 3 — motivo pelo qual o utilizador não pode aprovar a regularização (null = pode).
 * Quem contou não pode aprovar (segregação de funções).
 */
export function approvalBlockedReason(actor: AuthContext, inv: InventoryAccessState): string | null {
  if (!isApprover(actor, inv.businessUnitId)) return 'A aprovação está reservada ao Administrador da UN ou ao Super Admin de UN.';
  if (inv.countedByIds.includes(actor.userId)) {
    return 'Registou contagens neste inventário: por segregação de funções não pode aprovar a regularização.';
  }
  return null;
}

/** Ações disponíveis por estado e perfil. */
export function inventoryActions(actor: AuthContext, inv: InventoryAccessState, hasPointAccess: boolean): InventoryAction[] {
  if (!hasPointAccess) return [];
  const manager = isInventoryManager(actor);
  const actions: InventoryAction[] = [];
  switch (inv.status) {
    case 'DRAFT':
      if (manager) actions.push('EDIT', 'START', 'CANCEL');
      break;
    case 'COUNTING':
      if (canCount(actor, inv.counterIds)) actions.push('COUNT', 'ADD_LINE');
      if (manager) actions.push('CLOSE_COUNT', 'CANCEL');
      break;
    case 'REVIEW':
      if (manager) actions.push('RECOUNT', 'REGULARIZE', 'CANCEL');
      break;
    case 'PENDING_APPROVAL':
      if (approvalBlockedReason(actor, inv) === null) actions.push('APPROVE', 'RETURN');
      if (manager) actions.push('CANCEL');
      break;
    default:
      break;
  }
  return actions;
}

/** Contagem às cegas: durante a contagem só os gestores veem a quantidade do sistema. */
export function seesSystemQty(actor: AuthContext, inv: { status: InventoryStatus; blindCount: boolean }): boolean {
  if (inv.status === 'DRAFT') return false;
  if (inv.status === 'COUNTING' && inv.blindCount) return isInventoryManager(actor);
  return true;
}

/** UC-S08 2.5 — por omissão bloqueia movimentos apenas no inventário Total. */
export function defaultBlockMovements(type: InventoryType): boolean {
  return type === 'TOTAL';
}

// ─── Geração das linhas e snapshot (passos 3 e 4) ──────────────────────────────

export interface LotStock {
  productId: string;
  lotNumber: string;
  expiryDate: Date;
  quantity: number;
}

export interface GeneratedLine {
  productId: string;
  lotNumber: string | null;
  expiryDate: Date | null;
}

/**
 * Passo 3 — linhas a contar. Produtos com validade: uma linha por lote com quantidade e mais
 * uma linha sem lote quando o saldo excede a soma dos lotes (ou quando não há lotes).
 * Restantes produtos: uma linha sem lote.
 */
export function generateLines(
  products: readonly { id: string; tracksExpiry: boolean }[],
  balances: ReadonlyMap<string, number>,
  lots: readonly LotStock[],
): GeneratedLine[] {
  const lines: GeneratedLine[] = [];
  for (const p of products) {
    if (!p.tracksExpiry) {
      lines.push({ productId: p.id, lotNumber: null, expiryDate: null });
      continue;
    }
    const own = lots
      .filter((l) => l.productId === p.id && l.quantity > 1e-9)
      .sort((a, b) => a.expiryDate.getTime() - b.expiryDate.getTime() || a.lotNumber.localeCompare(b.lotNumber));
    for (const l of own) lines.push({ productId: p.id, lotNumber: l.lotNumber, expiryDate: l.expiryDate });
    const lotSum = own.reduce((s, l) => s + l.quantity, 0);
    if (own.length === 0 || (balances.get(p.id) ?? 0) - lotSum > 1e-9) {
      lines.push({ productId: p.id, lotNumber: null, expiryDate: null });
    }
  }
  return lines;
}

/**
 * Passo 4 — quantidade do sistema de uma linha: lote → quantidade do lote; produto sem validade →
 * saldo; linha sem lote de produto com validade → saldo menos a soma dos lotes.
 */
export function snapshotQty(
  line: { productId: string; lotNumber: string | null },
  tracksExpiry: boolean,
  balance: number,
  lots: readonly LotStock[],
): number {
  const own = lots.filter((l) => l.productId === line.productId);
  if (line.lotNumber) return round3(own.find((l) => l.lotNumber === line.lotNumber)?.quantity ?? 0);
  if (!tracksExpiry) return round3(balance);
  return round3(Math.max(balance - own.reduce((s, l) => s + l.quantity, 0), 0));
}

// ─── Apuramento (passos 6–7, A1) ───────────────────────────────────────────────

/** A1 — quantidade considerada para uma linha não contada ao concluir a contagem. */
export function uncountedQty(policy: UncountedPolicy, systemQty: number): number {
  return policy === 'ZERO' ? 0 : systemQty;
}

export interface ReconciledLine {
  diffQty: number;
  diffValue: number;
  /** null quando a quantidade do sistema é zero e foi contada quantidade (variação infinita). */
  diffPct: number | null;
  /** Fora da tolerância da UN (ou stock encontrado sem existir no sistema). */
  flagged: boolean;
}

/** Passo 7 — diferença em unidades, valor e percentagem, com destaque acima da tolerância. */
export function reconcileLine(
  line: { systemQty: number; countedQty: number; unitCost: number },
  tolerancePct: number,
): ReconciledLine {
  const diffQty = round3(line.countedQty - line.systemQty);
  const diffValue = round2(diffQty * line.unitCost);
  let diffPct: number | null;
  if (line.systemQty > 0) diffPct = Math.round((diffQty / line.systemQty) * 1000) / 10;
  else diffPct = line.countedQty > 0 ? null : 0;
  const flagged = diffPct === null ? true : Math.abs(diffPct) > tolerancePct;
  return { diffQty, diffValue, diffPct, flagged };
}

export interface ReconciliationTotals {
  lines: number;
  withDifference: number;
  flagged: number;
  /** Valor das sobras (diferenças positivas). */
  positiveValue: number;
  /** Valor das faltas (diferenças negativas, em valor absoluto). */
  negativeValue: number;
  netValue: number;
  /** Soma do valor absoluto das diferenças — comparada com o limite de aprovação (passo 10). */
  absValue: number;
}

export function reconciliationTotals(lines: readonly ReconciledLine[]): ReconciliationTotals {
  let positive = 0;
  let negative = 0;
  let withDifference = 0;
  let flagged = 0;
  for (const l of lines) {
    if (Math.abs(l.diffQty) > 1e-9) withDifference++;
    if (l.flagged) flagged++;
    if (l.diffValue > 0) positive += l.diffValue;
    else negative += -l.diffValue;
  }
  return {
    lines: lines.length,
    withDifference,
    flagged,
    positiveValue: round2(positive),
    negativeValue: round2(negative),
    netValue: round2(positive - negative),
    absValue: round2(positive + negative),
  };
}

/** Passo 10 / A2 — acima do limite de valor da UN exige aprovação. */
export function requiresApproval(absValue: number, approvalLimit: number): boolean {
  return absValue > approvalLimit + 1e-9;
}

/** Passo 9 — linhas destacadas sem motivo (o motivo é obrigatório nas diferenças relevantes). */
export function missingReasons(lines: readonly { id: string; flagged: boolean; diffQty: number; reason: string | null }[]): string[] {
  return lines.filter((l) => l.flagged && Math.abs(l.diffQty) > 1e-9 && (l.reason ?? '').trim().length < 3).map((l) => l.id);
}

/** Passo 11 — movimento de ajuste da linha: + entrada, − saída (aplicado ao stock atual). */
export function adjustmentOf(line: { systemQty: number; countedQty: number }): { direction: 'IN' | 'OUT'; quantity: number } | null {
  const diff = round3(line.countedQty - line.systemQty);
  if (Math.abs(diff) < 1e-9) return null;
  return diff > 0 ? { direction: 'IN', quantity: diff } : { direction: 'OUT', quantity: -diff };
}

export function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
