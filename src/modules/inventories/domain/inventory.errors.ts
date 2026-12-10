import { BusinessRuleViolationError, DomainError } from '@/shared/domain/errors/domain.error';

/** O inventário mudou de estado entretanto (outro utilizador atuou primeiro). */
export class InventoryChangedError extends DomainError {
  constructor() {
    super('O inventário foi alterado por outro utilizador. Atualize a página e tente novamente.', 'INVENTORY_CHANGED', 409);
  }
}

export interface InventoryConflict {
  productId: string;
  productName: string;
  inventoryId: string;
  inventoryNumber: string | null;
}

/** Regra 1 — só pode existir um inventário aberto por produto e ponto de stock. */
export class InventoryOverlapError extends BusinessRuleViolationError {
  constructor(public readonly conflicts: InventoryConflict[]) {
    const numbers = [...new Set(conflicts.map((c) => c.inventoryNumber ?? 'em rascunho'))].join(', ');
    const names = [...new Set(conflicts.map((c) => c.productName))];
    const sample = names.slice(0, 3).join(', ') + (names.length > 3 ? ` e mais ${names.length - 3}` : '');
    super(
      `${names.length} produto(s) já estão incluídos no inventário aberto ${numbers} deste ponto de stock (${sample}). ` +
        'Regularize ou cancele esse inventário, ou retire os produtos da seleção.',
      'INVENTORY_OVERLAP',
    );
    this.details = { conflicts };
  }
}
