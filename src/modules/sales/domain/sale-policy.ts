import { AuthContext, Role } from '@/shared/domain/auth-context';

/**
 * UC-S16 — Vendas. Cada venda num ponto de stock que vende emite uma fatura (FT <ano>/<nº>,
 * série da UN) e dá saída imediata do stock. O StockMan não é um programa de faturação
 * certificado pela AGT e não comunica com nenhum.
 */
export const SALE_STATUSES = ['ISSUED', 'CANCELLED'] as const;
export type SaleStatus = (typeof SALE_STATUSES)[number];

/** Numerário, Multicaixa/TPA, Transferência, Outro. */
export const PAYMENT_METHODS = ['CASH', 'CARD', 'TRANSFER', 'OTHER'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const DEFAULT_CUSTOMER = 'Consumidor final';

/** Série das faturas na tabela de sequências (uma por UN e por ano). */
export const INVOICE_DOC_TYPE = 'FT';

/** Número da fatura: FT 2026/000123. */
export function invoiceNumber(year: number, sequence: number): string {
  return `${INVOICE_DOC_TYPE} ${year}/${String(sequence).padStart(6, '0')}`;
}

export type SaleAction = 'CANCEL';

const SELLER_ROLES: readonly Role[] = ['BU_ADMIN', 'STOCK_MANAGER', 'WAREHOUSE_OPERATOR'];
const CANCEL_ROLES: readonly Role[] = ['SUPER_ADMIN', 'BU_ADMIN', 'STOCK_MANAGER'];

/** Vende: Super Admin, ou quem tem a permissão "Vender" (Admin da UN, Gestor ou Operador). */
export function canSell(actor: AuthContext): boolean {
  if (actor.role === 'SUPER_ADMIN') return true;
  return SELLER_ROLES.includes(actor.role) && actor.permissions.includes('SELL');
}

/** Anula (devolve o stock): quem vende e é Gestor de Stock, Admin da UN ou Super Admin. */
export function canCancelSales(actor: AuthContext): boolean {
  return canSell(actor) && CANCEL_ROLES.includes(actor.role);
}

export function saleActions(actor: AuthContext, sale: { status: SaleStatus }): SaleAction[] {
  if (!canSell(actor) || sale.status !== 'ISSUED') return [];
  return canCancelSales(actor) ? ['CANCEL'] : [];
}

// ─── Cálculo ──────────────────────────────────────────────────────────────────

export interface SaleLineInput {
  quantity: number;
  unitPrice: number;
  /** 0–100 */
  discountPct: number;
  /** 0–100 */
  taxRate: number;
}

export interface SaleLineAmounts {
  /** Valor do desconto, na mesma base do preço (com ou sem IVA) */
  discount: number;
  /** Base tributável (sem IVA, depois do desconto) */
  netAmount: number;
  taxAmount: number;
  total: number;
}

export interface SaleTotals {
  discountTotal: number;
  netTotal: number;
  taxTotal: number;
  total: number;
}

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Valores de uma linha. Preço × quantidade − desconto dá o valor da linha; com preços com IVA
 * esse valor já é o total e o IVA é extraído; com preços sem IVA o IVA é acrescentado.
 */
export function lineAmounts(line: SaleLineInput, pricesIncludeTax: boolean): SaleLineAmounts {
  const gross = r2(line.quantity * line.unitPrice);
  const discount = r2((gross * line.discountPct) / 100);
  const value = r2(gross - discount);
  if (pricesIncludeTax) {
    const netAmount = r2(value / (1 + line.taxRate / 100));
    return { discount, netAmount, taxAmount: r2(value - netAmount), total: value };
  }
  const taxAmount = r2((value * line.taxRate) / 100);
  return { discount, netAmount: value, taxAmount, total: r2(value + taxAmount) };
}

export function saleTotals(lines: SaleLineAmounts[]): SaleTotals {
  return {
    discountTotal: r2(lines.reduce((s, l) => s + l.discount, 0)),
    netTotal: r2(lines.reduce((s, l) => s + l.netAmount, 0)),
    taxTotal: r2(lines.reduce((s, l) => s + l.taxAmount, 0)),
    total: r2(lines.reduce((s, l) => s + l.total, 0)),
  };
}

/** Taxa de IVA da linha: a do produto, se tiver; senão a da UN. */
export function taxRateFor(productRate: number | null, businessUnitRate: number): number {
  return productRate ?? businessUnitRate;
}
