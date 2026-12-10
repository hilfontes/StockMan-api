import { AuthContext, Role } from '@/shared/domain/auth-context';

export const RECEIPT_STATUSES = ['EXPECTED', 'IN_PROGRESS', 'PENDING_APPROVAL', 'CONFIRMED', 'CANCELLED', 'VOIDED'] as const;
export type ReceiptStatus = (typeof RECEIPT_STATUSES)[number];

export const RECEIPT_TABS = {
  ALL: [...RECEIPT_STATUSES],
  EXPECTED: ['EXPECTED'],
  IN_PROGRESS: ['IN_PROGRESS'],
  PENDING_APPROVAL: ['PENDING_APPROVAL'],
  CONFIRMED: ['CONFIRMED'],
  CANCELLED: ['CANCELLED', 'VOIDED'],
} as const satisfies Record<string, readonly ReceiptStatus[]>;
export type ReceiptTab = keyof typeof RECEIPT_TABS;

export const SUPPLIER_DOCUMENT_TYPES = ['DELIVERY_NOTE', 'INVOICE', 'INVOICE_RECEIPT'] as const;
export type SupplierDocumentType = (typeof SUPPLIER_DOCUMENT_TYPES)[number];

export type ReceiptAction = 'EDIT' | 'RECEIVE' | 'CONFIRM' | 'APPROVE' | 'CANCEL' | 'VOID';

const MANAGERS: readonly Role[] = ['SUPER_ADMIN', 'BU_ADMIN', 'STOCK_MANAGER'];
const OPERATORS: readonly Role[] = [...MANAGERS, 'WAREHOUSE_OPERATOR'];

export function isReceiptManager(actor: AuthContext): boolean {
  return MANAGERS.includes(actor.role);
}

export function isReceiptOperator(actor: AuthContext): boolean {
  return OPERATORS.includes(actor.role);
}

/** Ações por estado e perfil (UC-T08 Estados, A1, A2, A5). */
export function receiptActions(
  actor: AuthContext,
  r: { status: ReceiptStatus; createdById: string; businessUnitId: string },
  hasPointAccess: boolean,
): ReceiptAction[] {
  if (!hasPointAccess) return [];
  const operator = isReceiptOperator(actor);
  const manager = isReceiptManager(actor);
  const actions: ReceiptAction[] = [];
  switch (r.status) {
    case 'EXPECTED':
      if (manager) actions.push('EDIT');
      if (operator) actions.push('RECEIVE');
      if (manager || r.createdById === actor.userId) actions.push('CANCEL');
      break;
    case 'IN_PROGRESS':
      if (operator) actions.push('EDIT', 'CONFIRM');
      if (manager || r.createdById === actor.userId) actions.push('CANCEL');
      break;
    case 'PENDING_APPROVAL':
      if (manager) actions.push('APPROVE', 'EDIT');
      if (manager || r.createdById === actor.userId) actions.push('CANCEL');
      break;
    case 'CONFIRMED':
      if (actor.role === 'SUPER_ADMIN' || (actor.role === 'BU_ADMIN' && actor.businessUnitId === r.businessUnitId)) {
        actions.push('VOID');
      }
      break;
    default:
      break;
  }
  return actions;
}

/** Variação percentual do custo face ao preço de custo atual (UC-T08 4.1). */
export function costVariancePct(unitCost: number, currentCost: number): number | null {
  if (currentCost <= 0) return null;
  return Math.round(((unitCost - currentCost) / currentCost) * 1000) / 10;
}

export interface LineWarning {
  code: 'COST_VARIANCE' | 'SHORT_SHELF_LIFE';
  message: string;
}

/** Alertas não bloqueantes por linha (UC-T08 4.1 e 4.2). */
export function lineWarnings(
  line: { unitCost: number; expiryDate: Date | null; quantity: number },
  product: { costPrice: number },
  settings: { costVarianceAlertPct: number; minShelfLifeDays: number },
  today = new Date(),
): LineWarning[] {
  const warnings: LineWarning[] = [];
  const variance = costVariancePct(line.unitCost, product.costPrice);
  if (variance !== null && Math.abs(variance) > settings.costVarianceAlertPct) {
    warnings.push({
      code: 'COST_VARIANCE',
      message: `Custo ${variance > 0 ? '+' : ''}${variance}% face ao preço de custo atual (limite ${settings.costVarianceAlertPct}%)`,
    });
  }
  if (line.expiryDate && line.quantity > 0) {
    const days = Math.floor((startOfDay(line.expiryDate) - startOfDay(today)) / 86_400_000);
    if (days < settings.minShelfLifeDays) {
      warnings.push({ code: 'SHORT_SHELF_LIFE', message: `Validade de ${days} dia(s), abaixo do mínimo aceitável (${settings.minShelfLifeDays})` });
    }
  }
  return warnings;
}

/** Custo médio ponderado das linhas de um produto (para atualizar o preço de custo — UC-T08 6.2). */
export function weightedCost(lines: { quantity: number; unitCost: number }[]): number | null {
  const qty = lines.reduce((s, l) => s + l.quantity, 0);
  if (qty <= 0) return null;
  return Math.round((lines.reduce((s, l) => s + l.quantity * l.unitCost, 0) / qty) * 10_000) / 10_000;
}

export function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}
