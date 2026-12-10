import { BusinessRuleViolationError, DomainError } from '@/shared/domain/errors/domain.error';

export class InvalidUserScopeError extends BusinessRuleViolationError {
  constructor(message: string) {
    super(message, 'INVALID_USER_SCOPE');
  }
}

export class EmailAlreadyInUseError extends DomainError {
  constructor(email: string) {
    super(`O email "${email}" já está registado na plataforma`, 'EMAIL_ALREADY_IN_USE', 409);
  }
}

export class CannotDeactivateSelfError extends BusinessRuleViolationError {
  constructor() {
    super('Não pode desativar a sua própria conta', 'CANNOT_DEACTIVATE_SELF');
  }
}

export class LastSuperAdminError extends BusinessRuleViolationError {
  constructor() {
    super('A Organização tem de manter pelo menos um Super Admin de UN ativo', 'LAST_SUPER_ADMIN');
  }
}

export class InvalidActivationTokenError extends DomainError {
  constructor() {
    super('O link de ativação é inválido ou expirou', 'INVALID_ACTIVATION_TOKEN', 400);
  }
}
