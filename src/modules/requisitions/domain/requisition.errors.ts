import { DomainError } from '@/shared/domain/errors/domain.error';

/** A requisição mudou entretanto (outro utilizador atuou primeiro). */
export class RequisitionChangedError extends DomainError {
  constructor() {
    super('A requisição foi alterada por outro utilizador. Atualize a página e tente novamente.', 'REQUISITION_CHANGED', 409);
  }
}
