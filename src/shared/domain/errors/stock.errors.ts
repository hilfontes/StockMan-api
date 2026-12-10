import { BusinessRuleViolationError } from './domain.error';

export interface StockShortfall {
  stockPointId: string;
  productId: string;
  requested: number;
  available: number;
  lotNumber?: string;
}

/** Stock disponível (físico − reservado) ou físico insuficiente (regra 4.2 do fluxo de tramitação). */
export class InsufficientStockError extends BusinessRuleViolationError {
  constructor(public readonly shortfalls: StockShortfall[], message?: string) {
    super(
      message ??
        `Stock disponível insuficiente em ${shortfalls.length} linha(s). Reduza as quantidades ou atualize o stock.`,
      'INSUFFICIENT_STOCK',
    );
    this.details = { shortfalls };
  }
}

/** UC-S08 4 — produto/ponto em inventário com bloqueio de movimentos. */
export class StockLockedByInventoryError extends BusinessRuleViolationError {
  constructor(public readonly locks: { stockPointId: string; productId: string; inventoryId: string; inventoryNumber: string | null }[]) {
    const numbers = [...new Set(locks.map((l) => l.inventoryNumber ?? 'em rascunho'))].join(', ');
    super(
      `${locks.length} produto(s) estão bloqueados pelo inventário ${numbers}. Aguarde a regularização ou cancelamento do inventário.`,
      'STOCK_LOCKED_BY_INVENTORY',
    );
    this.details = { locks };
  }
}

/** Lote inexistente, expirado ou sem quantidade suficiente no ponto (regra 4.6). */
export class LotUnavailableError extends BusinessRuleViolationError {
  constructor(lotNumber: string, detail: string) {
    super(`Lote "${lotNumber}": ${detail}`, 'LOT_UNAVAILABLE');
  }
}
