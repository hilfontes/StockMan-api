import { BusinessRuleViolationError, DomainError } from '@/shared/domain/errors/domain.error';

export class OrganizationAlreadyInStatusError extends BusinessRuleViolationError {
  constructor(status: string) {
    super(`A Organização já está no estado ${status}`, 'ORGANIZATION_ALREADY_IN_STATUS');
  }
}

export class OrganizationDuplicateError extends DomainError {
  constructor(field: 'code' | 'name' | 'nif', value: string) {
    const label = { code: 'código', name: 'nome', nif: 'NIF' }[field];
    super(`Já existe uma Organização com o ${label} "${value}"`, `ORGANIZATION_DUPLICATE_${field.toUpperCase()}`, 409);
  }
}

export class ConfirmationMismatchError extends BusinessRuleViolationError {
  constructor() {
    super('Para confirmar, escreva exatamente o nome da Organização', 'CONFIRMATION_MISMATCH');
  }
}
