import { DomainError } from '@/shared/domain/errors/domain.error';

/** A remessa mudou de estado entretanto (outro utilizador atuou primeiro). */
export class TransferChangedError extends DomainError {
  constructor() {
    super('A remessa foi alterada por outro utilizador. Atualize a página e tente novamente.', 'TRANSFER_CHANGED', 409);
  }
}
