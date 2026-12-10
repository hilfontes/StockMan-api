import { AuthContext, Role } from '@/shared/domain/auth-context';
import { StockShortfall } from '@/shared/domain/errors/stock.errors';

export const ADJUSTMENT_STATUSES = ['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'CANCELLED'] as const;
export type AdjustmentStatus = (typeof ADJUSTMENT_STATUSES)[number];

/** UC-S09 2.3 — motivos (lista fixa; a lista configurável por Organização fica para "Configurações"). */
export const ADJUSTMENT_REASONS = ['BREAKAGE', 'THEFT', 'EXPIRED', 'INTERNAL_CONSUMPTION', 'GIFT_SAMPLE', 'ERROR_CORRECTION', 'OTHER'] as const;
export type AdjustmentReason = (typeof ADJUSTMENT_REASONS)[number];

/** UC-S09 2.2 — Saída (quebra/perda) ou Entrada (sobra/correção). */
export const ADJUSTMENT_DIRECTIONS = ['OUT', 'IN'] as const;
export type AdjustmentDirection = (typeof ADJUSTMENT_DIRECTIONS)[number];

/** Separadores de estado da lista. */
export const ADJUSTMENT_TABS = {
  ALL: [...ADJUSTMENT_STATUSES],
  DRAFT: ['DRAFT'],
  SUBMITTED: ['SUBMITTED'],
  APPROVED: ['APPROVED'],
  REJECTED: ['REJECTED'],
  CANCELLED: ['CANCELLED'],
} as const satisfies Record<string, readonly AdjustmentStatus[]>;
export type AdjustmentTab = keyof typeof ADJUSTMENT_TABS;

export type AdjustmentAction = 'EDIT' | 'DELETE' | 'SUBMIT' | 'APPROVE' | 'REJECT' | 'CANCEL';

const MANAGERS: readonly Role[] = ['SUPER_ADMIN', 'BU_ADMIN', 'STOCK_MANAGER'];

/** Factos do ajuste necessários para decidir permissões (sem base de dados). */
export interface AdjustmentFacts {
  status: AdjustmentStatus;
  createdById: string;
  businessUnitId: string;
}

/** UC-S09 1 — criar, editar e submeter: Gestor de Stock, Admin da UN e Super Admin com acesso ao ponto. */
export function canCreateAdjustments(actor: AuthContext): boolean {
  return MANAGERS.includes(actor.role);
}

/**
 * UC-S09 7 — quem pode aprovar/rejeitar: Admin da UN do ponto, Super Admin ou utilizador com
 * "Aprovar Ajustes" com acesso ao ponto. O criador nunca aprova o próprio ajuste.
 * Devolve null quando pode aprovar, ou o motivo pelo qual não pode.
 */
export function approvalBlocker(actor: AuthContext, a: Pick<AdjustmentFacts, 'createdById' | 'businessUnitId'>, hasPointAccess: boolean): string | null {
  if (!hasPointAccess) return 'Sem acesso ao ponto de stock do ajuste';
  const approver =
    actor.role === 'SUPER_ADMIN' ||
    (actor.role === 'BU_ADMIN' && actor.businessUnitId === a.businessUnitId) ||
    actor.permissions.includes('APPROVE_ADJUSTMENTS');
  if (!approver) return 'A aprovação é reservada ao Administrador da UN ou a utilizadores com a permissão "Aprovar Ajustes"';
  if (a.createdById === actor.userId) return 'Não pode aprovar um ajuste criado por si (o aprovador tem de ser diferente do criador)';
  return null;
}

/** Ações disponíveis por estado e perfil (UC-S09 Estados, 5–7, A1). */
export function adjustmentActions(actor: AuthContext, a: AdjustmentFacts, hasPointAccess: boolean): AdjustmentAction[] {
  if (!hasPointAccess) return [];
  const manager = canCreateAdjustments(actor);
  const actions: AdjustmentAction[] = [];
  switch (a.status) {
    case 'DRAFT':
      if (manager) actions.push('EDIT', 'SUBMIT', 'DELETE');
      break;
    case 'SUBMITTED':
      if (approvalBlocker(actor, a, hasPointAccess) === null) actions.push('APPROVE', 'REJECT');
      if (manager || a.createdById === actor.userId) actions.push('CANCEL');
      break;
    default:
      break;
  }
  return actions;
}

const STATUS_HINT: Partial<Record<AdjustmentAction, string>> = {
  EDIT: 'Só rascunhos podem ser editados',
  DELETE: 'Só rascunhos podem ser eliminados',
  SUBMIT: 'Só rascunhos podem ser submetidos',
  APPROVE: 'Só ajustes submetidos podem ser aprovados',
  REJECT: 'Só ajustes submetidos podem ser rejeitados',
  CANCEL: 'Só rascunhos ou ajustes por aprovar podem ser cancelados',
};

/** Mensagem para uma ação recusada (estado errado ou perfil sem permissão). */
export function actionDeniedMessage(actor: AuthContext, a: AdjustmentFacts, action: AdjustmentAction): string {
  const validStatus: Record<AdjustmentAction, AdjustmentStatus[]> = {
    EDIT: ['DRAFT'],
    DELETE: ['DRAFT'],
    SUBMIT: ['DRAFT'],
    APPROVE: ['SUBMITTED'],
    REJECT: ['SUBMITTED'],
    CANCEL: ['DRAFT', 'SUBMITTED'],
  };
  if (!validStatus[action].includes(a.status)) return STATUS_HINT[action] ?? 'Operação não permitida no estado atual';
  if (action === 'APPROVE' || action === 'REJECT') return approvalBlocker(actor, a, true) ?? 'Não tem permissão para esta operação';
  return 'Não tem permissão para esta operação';
}

/**
 * UC-S09 6 — aplicação imediata quando o valor total é estritamente inferior ao limite da UN.
 * Limite 0 = aprovação sempre obrigatória.
 */
export function isAutoApproved(totalValue: number, autoApproveLimit: number): boolean {
  return totalValue < autoApproveLimit;
}

export function lineValue(quantity: number, unitCost: number): number {
  return Math.round(quantity * unitCost * 100) / 100;
}

/** Valor total do ajuste (Σ quantidade × custo unitário), em 2 casas decimais. */
export function adjustmentTotal(lines: { quantity: number; unitCost: number }[]): number {
  return Math.round(lines.reduce((s, l) => s + l.quantity * l.unitCost, 0) * 100) / 100;
}

export interface LineCheck {
  productId: string;
  lotNumber: string | null;
  quantity: number;
}

/**
 * UC-S09 4 / A2 — linhas de saída acima do disponível. Disponível = físico − reservado (por
 * produto); por lote, a quantidade do lote. As quantidades do mesmo produto/lote são somadas.
 */
export function outShortfalls(
  stockPointId: string,
  lines: LineCheck[],
  balances: Map<string, { quantity: number; reserved: number }>,
  lots: Map<string, number>,
): StockShortfall[] {
  const byProduct = new Map<string, number>();
  const byLot = new Map<string, { productId: string; lotNumber: string; quantity: number }>();
  for (const l of lines) {
    byProduct.set(l.productId, r3((byProduct.get(l.productId) ?? 0) + l.quantity));
    if (l.lotNumber) {
      const k = lotKey(l.productId, l.lotNumber);
      const cur = byLot.get(k);
      byLot.set(k, { productId: l.productId, lotNumber: l.lotNumber, quantity: r3((cur?.quantity ?? 0) + l.quantity) });
    }
  }
  const shortfalls: StockShortfall[] = [];
  for (const [productId, requested] of byProduct) {
    const b = balances.get(productId) ?? { quantity: 0, reserved: 0 };
    const available = Math.max(r3(b.quantity - b.reserved), 0);
    if (requested > available + 1e-9) shortfalls.push({ stockPointId, productId, requested, available });
  }
  for (const [k, lot] of byLot) {
    const available = Math.max(lots.get(k) ?? 0, 0);
    if (lot.quantity > available + 1e-9) {
      shortfalls.push({ stockPointId, productId: lot.productId, lotNumber: lot.lotNumber, requested: lot.quantity, available });
    }
  }
  return shortfalls;
}

export const lotKey = (productId: string, lotNumber: string) => `${productId}|${lotNumber}`;

export type LotResolution =
  | { ok: true; lotNumber: string | null; expiryDate: Date | null }
  | { ok: false; code: 'LOT_REQUIRED' | 'LOT_UNAVAILABLE' | 'EXPIRY_MISMATCH'; message: string };

/**
 * UC-S09 3 — regras de lote por linha:
 * - produto sem controlo de validade: sem lote;
 * - saída: lote existente no ponto (a validade vem do lote);
 * - entrada: lote + validade (lote novo ou existente com a mesma validade).
 */
export function resolveLineLot(
  direction: AdjustmentDirection,
  product: { name: string; tracksExpiry: boolean },
  input: { lotNumber?: string | null; expiryDate?: Date | null },
  existing: { expiryDate: Date } | null,
): LotResolution {
  if (!product.tracksExpiry) return { ok: true, lotNumber: null, expiryDate: null };
  const lotNumber = input.lotNumber?.trim() || null;
  if (!lotNumber) return { ok: false, code: 'LOT_REQUIRED', message: `"${product.name}" controla validade: indique o lote` };
  if (direction === 'OUT') {
    if (!existing) return { ok: false, code: 'LOT_UNAVAILABLE', message: `Lote "${lotNumber}" de "${product.name}" não existe no ponto de stock` };
    return { ok: true, lotNumber, expiryDate: existing.expiryDate };
  }
  const expiryDate = input.expiryDate ?? existing?.expiryDate ?? null;
  if (!expiryDate) return { ok: false, code: 'LOT_REQUIRED', message: `"${product.name}" (lote ${lotNumber}): indique a validade` };
  if (existing && dayOf(existing.expiryDate) !== dayOf(expiryDate)) {
    return {
      ok: false,
      code: 'EXPIRY_MISMATCH',
      message: `O lote "${lotNumber}" de "${product.name}" já existe com validade ${dayOf(existing.expiryDate)}`,
    };
  }
  return { ok: true, lotNumber, expiryDate };
}

/** Dia (AAAA-MM-DD, UTC) — as validades são colunas DATE. */
export function dayOf(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function r3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
