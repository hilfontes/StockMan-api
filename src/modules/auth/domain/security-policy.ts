import { AuthContext, Role } from '@/shared/domain/auth-context';

/**
 * Regras puras de segurança da autenticação (sem base de dados): bloqueio de conta (UC-A04),
 * 2FA (UC-A01), sessões (UC-A03) e tokens de redefinição de password (UC-A02).
 */

const MINUTE = 60_000;

// ── Configuração global (PlatformSettings) ─────────────────────────────────────

export interface SecuritySettings {
  sessionIdleMinutes: number;
  sessionIdleMinutesExtended: number;
  sessionWarningMinutes: number;
  singleSessionPerUser: boolean;
  maxFailedLogins: number;
  failedLoginResetMinutes: number;
  requireTwoFactorPlatformAdmins: boolean;
}

export const DEFAULT_SECURITY_SETTINGS: SecuritySettings = {
  sessionIdleMinutes: 30,
  sessionIdleMinutesExtended: 60,
  sessionWarningMinutes: 5,
  singleSessionPerUser: true,
  maxFailedLogins: 5,
  failedLoginResetMinutes: 30,
  requireTwoFactorPlatformAdmins: false,
};

// ── UC-A04 — Bloqueio após tentativas falhadas ─────────────────────────────────

export interface FailedLoginState {
  failedLoginCount: number;
  lastFailedLoginAt: Date | null;
}

/**
 * Regista uma tentativa falhada. O contador recomeça quando a última falha tem mais de
 * `failedLoginResetMinutes` (critério 1.2); ao atingir `maxFailedLogins` a conta é bloqueada.
 */
export function registerFailedLogin(
  state: FailedLoginState,
  settings: Pick<SecuritySettings, 'maxFailedLogins' | 'failedLoginResetMinutes'>,
  now = new Date(),
): { failedLoginCount: number; lastFailedLoginAt: Date; lock: boolean } {
  const stale =
    !state.lastFailedLoginAt || now.getTime() - state.lastFailedLoginAt.getTime() > settings.failedLoginResetMinutes * MINUTE;
  const failedLoginCount = (stale ? 0 : state.failedLoginCount) + 1;
  return { failedLoginCount, lastFailedLoginAt: now, lock: failedLoginCount >= settings.maxFailedLogins };
}

// ── UC-A01 — 2FA ───────────────────────────────────────────────────────────────

export const TWO_FACTOR_MAX_ATTEMPTS = 5;
export const TWO_FACTOR_LOCK_MINUTES = 30;
export const RECOVERY_CODE_COUNT = 10;

export type TwoFactorMethod = 'TOTP' | 'RECOVERY_CODE';

/** 2FA obrigatório: ativado pelo utilizador, exigido pela Organização ou, para a plataforma, pelas definições globais. */
export function isTwoFactorRequired(input: {
  role: Role;
  twoFactorEnabled: boolean;
  organizationRequiresTwoFactor: boolean;
  platformRequiresTwoFactor: boolean;
}): boolean {
  if (input.twoFactorEnabled) return true;
  return isTwoFactorMandatory(input);
}

/** O 2FA é imposto (o utilizador não o pode desativar). */
export function isTwoFactorMandatory(input: {
  role: Role;
  organizationRequiresTwoFactor: boolean;
  platformRequiresTwoFactor: boolean;
}): boolean {
  return input.role === 'PLATFORM_ADMIN' ? input.platformRequiresTwoFactor : input.organizationRequiresTwoFactor;
}

export function isTwoFactorLocked(lockedUntil: Date | null, now = new Date()): boolean {
  return !!lockedUntil && lockedUntil.getTime() > now.getTime();
}

/** Código errado: à 5.ª falha o passo 2FA fica bloqueado 30 minutos (critério 3.2/3.3). */
export function registerTwoFactorFailure(
  failedCount: number,
  now = new Date(),
): { twoFactorFailedCount: number; twoFactorLockedUntil: Date | null; attemptsRemaining: number } {
  const count = failedCount + 1;
  if (count >= TWO_FACTOR_MAX_ATTEMPTS) {
    return { twoFactorFailedCount: 0, twoFactorLockedUntil: new Date(now.getTime() + TWO_FACTOR_LOCK_MINUTES * MINUTE), attemptsRemaining: 0 };
  }
  return { twoFactorFailedCount: count, twoFactorLockedUntil: null, attemptsRemaining: TWO_FACTOR_MAX_ATTEMPTS - count };
}

/** Código TOTP (6 dígitos) ou código de recuperação (XXXX-XXXX). */
export function detectTwoFactorMethod(code: string): TwoFactorMethod {
  return /^\d{6}$/.test(code.replace(/\s/g, '')) ? 'TOTP' : 'RECOVERY_CODE';
}

/** Normaliza um código de recuperação (maiúsculas, sem espaços nem hífenes). */
export function normalizeRecoveryCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

// ── UC-A03 — Sessões ───────────────────────────────────────────────────────────

export interface SessionState {
  endedAt: Date | null;
  expiresAt: Date;
  lastActivityAt: Date;
}

export type SessionCheck = 'ACTIVE' | 'ENDED' | 'EXPIRED' | 'IDLE_TIMEOUT';

/** Minutos de inatividade até ao aviso (timeout alargado para utilizadores em campo — critério 1.5). */
export function idleMinutesFor(settings: Pick<SecuritySettings, 'sessionIdleMinutes' | 'sessionIdleMinutesExtended'>, extended: boolean): number {
  return extended ? settings.sessionIdleMinutesExtended : settings.sessionIdleMinutes;
}

/**
 * Estado de uma sessão no servidor: terminada, expirada (fim absoluto do JWT) ou inativa há mais
 * de `idle + aviso` minutos (o aviso é mostrado pelo browser aos `idle` minutos — critérios 1.2/1.3).
 */
export function checkSession(session: SessionState, idleMinutes: number, warningMinutes: number, now = new Date()): SessionCheck {
  if (session.endedAt) return 'ENDED';
  if (session.expiresAt.getTime() <= now.getTime()) return 'EXPIRED';
  if (now.getTime() - session.lastActivityAt.getTime() > (idleMinutes + warningMinutes) * MINUTE) return 'IDLE_TIMEOUT';
  return 'ACTIVE';
}

/** A última atividade é gravada no máximo uma vez por minuto (evita uma escrita por pedido). */
export const ACTIVITY_TOUCH_INTERVAL_MS = 60_000;

export function shouldTouchActivity(lastActivityAt: Date, now = new Date()): boolean {
  return now.getTime() - lastActivityAt.getTime() >= ACTIVITY_TOUCH_INTERVAL_MS;
}

// ── UC-A02 — Tokens de redefinição de password ─────────────────────────────────

export const RESET_TOKEN_TTL_MINUTES = 15;
export const RESET_REQUESTS_PER_HOUR = 3;

export type ResetTokenStatus = 'VALID' | 'EXPIRED' | 'USED' | 'INVALID';

export function checkResetToken(token: { expiresAt: Date; usedAt: Date | null } | null, now = new Date()): ResetTokenStatus {
  if (!token) return 'INVALID';
  if (token.usedAt) return 'USED';
  if (token.expiresAt.getTime() <= now.getTime()) return 'EXPIRED';
  return 'VALID';
}

/** Máximo de 3 pedidos por email por hora (critério 3.2). */
export function canRequestPasswordReset(requestsInLastHour: number): boolean {
  return requestsInLastHour < RESET_REQUESTS_PER_HOUR;
}

// ── Quem administra a segurança de quem ────────────────────────────────────────

export interface SecurityTarget {
  id: string;
  role: Role;
  organizationId: string | null;
  businessUnitId: string | null;
}

/**
 * "Admin" nos casos de uso de autenticação: o Super Admin para a sua Organização, o Admin da
 * UN para os utilizadores da sua UN (nunca Super Admins) e o Administrador da Plataforma para
 * os Super Admins de UN e outros Administradores da Plataforma (UC-S03 / UC-S15).
 */
export function canAdministerUser(actor: AuthContext, target: SecurityTarget): boolean {
  if (actor.role === 'PLATFORM_ADMIN') return target.role === 'SUPER_ADMIN' || target.role === 'PLATFORM_ADMIN';
  if (!actor.organizationId || target.organizationId !== actor.organizationId) return false;
  if (target.role === 'PLATFORM_ADMIN') return false;
  if (actor.role === 'SUPER_ADMIN') return true;
  if (actor.role === 'BU_ADMIN') return target.role !== 'SUPER_ADMIN' && !!target.businessUnitId && target.businessUnitId === actor.businessUnitId;
  return false;
}
