import { BusinessRuleViolationError, DomainError } from '@/shared/domain/errors/domain.error';

export class BusinessUnitAlreadyInStatusError extends BusinessRuleViolationError {
  constructor(status: string) {
    super(`A Unidade de Negócio já está no estado ${status}`, 'BUSINESS_UNIT_ALREADY_IN_STATUS');
  }
}

export class BusinessUnitDuplicateError extends DomainError {
  constructor(field: 'code' | 'name', value: string) {
    super(
      `Já existe uma Unidade de Negócio com o ${field === 'code' ? 'código' : 'nome'} "${value}" nesta Organização`,
      `BUSINESS_UNIT_DUPLICATE_${field.toUpperCase()}`,
      409,
    );
  }
}

export class BusinessUnitHasPendingDocumentsError extends BusinessRuleViolationError {
  constructor(public readonly pending: string[]) {
    super(
      `Não é possível desativar: existem documentos pendentes (${pending.join(', ')})`,
      'BUSINESS_UNIT_HAS_PENDING_DOCUMENTS',
    );
  }
}

export class BusinessUnitCodeLockedError extends BusinessRuleViolationError {
  constructor() {
    super('O código não pode ser alterado porque já existem documentos emitidos com ele', 'BUSINESS_UNIT_CODE_LOCKED');
  }
}
