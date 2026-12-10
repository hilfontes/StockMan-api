import { BusinessRuleViolationError, DomainError } from '@/shared/domain/errors/domain.error';
import { PASSWORD_RULE_MESSAGES, PasswordRule, passwordViolations } from './password-policy';

/** Mensagem genérica: nunca revela se o email existe. */
export class InvalidCredentialsError extends DomainError {
  constructor() {
    super('Email ou password incorretos', 'INVALID_CREDENTIALS', 401);
  }
}

export class OrganizationInactiveError extends DomainError {
  constructor() {
    super('A sua Organização está desativada. Contacte o administrador.', 'ORGANIZATION_INACTIVE', 403);
  }
}

/** UC-A04 1.4 */
export class AccountLockedError extends DomainError {
  constructor() {
    super('Esta conta encontra-se bloqueada. Contacte o administrador do sistema.', 'ACCOUNT_LOCKED', 403);
  }
}

export class WeakPasswordError extends DomainError {
  constructor(violations: PasswordRule[]) {
    super(
      `A password não cumpre os requisitos: ${violations.map((v) => PASSWORD_RULE_MESSAGES[v].toLowerCase()).join('; ')}`,
      'WEAK_PASSWORD',
      422,
    );
    this.details = { violations, messages: violations.map((v) => PASSWORD_RULE_MESSAGES[v]) };
  }
}

export function assertStrongPassword(password: string): void {
  const violations = passwordViolations(password);
  if (violations.length) throw new WeakPasswordError(violations);
}

export class CurrentPasswordIncorrectError extends DomainError {
  constructor() {
    super('A password atual está incorreta', 'CURRENT_PASSWORD_INCORRECT', 422);
  }
}

// ── 2FA ──────────────────────────────────────────────────────────────────────

export class InvalidMfaChallengeError extends DomainError {
  constructor() {
    super('O pedido de verificação expirou. Inicie sessão novamente.', 'MFA_CHALLENGE_INVALID', 401);
  }
}

export class InvalidTwoFactorCodeError extends DomainError {
  constructor(attemptsRemaining?: number) {
    super(
      attemptsRemaining !== undefined
        ? `Código inválido. Restam ${attemptsRemaining} tentativa(s).`
        : 'Código inválido. Verifique a hora do dispositivo e tente novamente.',
      'INVALID_TWO_FACTOR_CODE',
      422,
    );
    if (attemptsRemaining !== undefined) this.details = { attemptsRemaining };
  }
}

export class TwoFactorLockedError extends DomainError {
  constructor(until: Date) {
    super(
      `Demasiadas tentativas de código. A verificação em dois passos está bloqueada até às ${until.toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit', timeZone: process.env.APP_TIMEZONE ?? 'Africa/Luanda' })}.`,
      'TWO_FACTOR_LOCKED',
      429,
    );
    this.details = { lockedUntil: until.toISOString() };
  }
}

export class TwoFactorSetupRequiredError extends BusinessRuleViolationError {
  constructor() {
    super('Configure primeiro a aplicação autenticadora', 'TWO_FACTOR_SETUP_REQUIRED');
  }
}

export class TwoFactorAlreadyEnabledError extends BusinessRuleViolationError {
  constructor() {
    super('A verificação em dois passos já está ativa', 'TWO_FACTOR_ALREADY_ENABLED');
  }
}

export class TwoFactorNotEnabledError extends BusinessRuleViolationError {
  constructor() {
    super('A verificação em dois passos não está ativa', 'TWO_FACTOR_NOT_ENABLED');
  }
}

export class TwoFactorMandatoryError extends BusinessRuleViolationError {
  constructor() {
    super('A verificação em dois passos é obrigatória para a sua conta e não pode ser desativada', 'TWO_FACTOR_MANDATORY');
  }
}

// ── Sessões ──────────────────────────────────────────────────────────────────

export type SessionRejection = 'ENDED' | 'SUPERSEDED' | 'FORCED_BY_ADMIN' | 'IDLE_TIMEOUT' | 'EXPIRED' | 'PASSWORD_CHANGED' | 'ACCOUNT_LOCKED' | 'INVALID';

const SESSION_MESSAGES: Record<SessionRejection, string> = {
  ENDED: 'A sessão terminou. Inicie sessão novamente.',
  SUPERSEDED: 'A sua sessão foi terminada porque iniciou sessão noutro dispositivo.',
  FORCED_BY_ADMIN: 'A sua sessão foi terminada pelo administrador.',
  IDLE_TIMEOUT: 'A sua sessão expirou por inatividade.',
  EXPIRED: 'A sua sessão expirou. Inicie sessão novamente.',
  PASSWORD_CHANGED: 'A password foi alterada. Inicie sessão novamente.',
  ACCOUNT_LOCKED: 'Esta conta encontra-se bloqueada. Contacte o administrador do sistema.',
  INVALID: 'Sessão inválida ou expirada',
};

/** 401 com o motivo (o frontend mostra a mensagem certa em /sessao-expirada). */
export class SessionEndedError extends DomainError {
  constructor(public readonly reason: SessionRejection) {
    super(SESSION_MESSAGES[reason], 'SESSION_ENDED', 401);
    this.details = { reason };
  }
}

export class CannotEndOwnSessionError extends BusinessRuleViolationError {
  constructor() {
    super('Para terminar a sua sessão atual use "Terminar sessão"', 'CANNOT_FORCE_OWN_SESSION');
  }
}

// ── Recuperação de password ──────────────────────────────────────────────────

export class ResetTokenExpiredError extends DomainError {
  constructor() {
    super('Este link expirou. Por favor, solicite um novo reset de password.', 'RESET_TOKEN_EXPIRED', 400);
  }
}

export class ResetTokenUsedError extends DomainError {
  constructor() {
    super('Este link já foi utilizado. Se não foi você, contacte o administrador.', 'RESET_TOKEN_USED', 400);
  }
}

export class ResetTokenInvalidError extends DomainError {
  constructor() {
    super('Este link de redefinição é inválido. Solicite um novo reset de password.', 'RESET_TOKEN_INVALID', 400);
  }
}

// ── Bloqueio de conta ────────────────────────────────────────────────────────

export class CannotUnlockSelfError extends BusinessRuleViolationError {
  constructor() {
    super('Não pode desbloquear a sua própria conta. O desbloqueio tem de ser feito por outro administrador.', 'CANNOT_UNLOCK_SELF');
  }
}

export class CannotResetOwnTwoFactorError extends BusinessRuleViolationError {
  constructor() {
    super('Não pode repor a sua própria verificação em dois passos. Use "Segurança" no seu perfil.', 'CANNOT_RESET_OWN_TWO_FACTOR');
  }
}

export class AccountNotLockedError extends BusinessRuleViolationError {
  constructor() {
    super('A conta não está bloqueada', 'ACCOUNT_NOT_LOCKED');
  }
}
