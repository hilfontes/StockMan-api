import { Role } from '@/shared/domain/auth-context';
import { SecuritySettings } from './security-policy';

export const SECURITY_REPOSITORY = Symbol('ISecurityRepository');

export type SessionEndReason =
  | 'LOGOUT'
  | 'IDLE_TIMEOUT'
  | 'EXPIRED'
  | 'SUPERSEDED'
  | 'FORCED_BY_ADMIN'
  | 'PASSWORD_CHANGED'
  | 'ACCOUNT_LOCKED'
  | 'ACCOUNT_DISABLED';

/** Estado de segurança de um utilizador (credenciais, bloqueio, 2FA). */
export interface SecurityUser {
  id: string;
  organizationId: string | null;
  organizationName: string | null;
  organizationRequiresTwoFactor: boolean;
  businessUnitId: string | null;
  name: string;
  email: string;
  role: Role;
  status: 'PENDING_ACTIVATION' | 'ACTIVE' | 'INACTIVE';
  passwordHash: string | null;
  passwordChangedAt: Date | null;
  failedLoginCount: number;
  lastFailedLoginAt: Date | null;
  lockedAt: Date | null;
  lockedReason: string | null;
  twoFactorEnabled: boolean;
  twoFactorSecret: string | null;
  twoFactorPendingSecret: string | null;
  twoFactorEnabledAt: Date | null;
  twoFactorFailedCount: number;
  twoFactorLockedUntil: Date | null;
  twoFactorRecoveryCodes: string[];
  extendedSessionTimeout: boolean;
}

export type SecurityUserChanges = Partial<
  Pick<
    SecurityUser,
    | 'passwordHash'
    | 'passwordChangedAt'
    | 'failedLoginCount'
    | 'lastFailedLoginAt'
    | 'lockedAt'
    | 'lockedReason'
    | 'twoFactorEnabled'
    | 'twoFactorSecret'
    | 'twoFactorPendingSecret'
    | 'twoFactorEnabledAt'
    | 'twoFactorFailedCount'
    | 'twoFactorLockedUntil'
    | 'twoFactorRecoveryCodes'
  >
> & { lastLoginAt?: Date };

export interface SessionRecord {
  id: string;
  userId: string;
  organizationId: string | null;
  createdAt: Date;
  lastActivityAt: Date;
  expiresAt: Date;
  endedAt: Date | null;
  endReason: SessionEndReason | null;
  ip: string | null;
  userAgent: string | null;
  twoFactorMethod: string | null;
}

/** Sessão com o utilizador (validação de cada pedido). */
export interface SessionWithUser extends SessionRecord {
  userEmail: string;
  extendedSessionTimeout: boolean;
}

export interface ActiveSessionRow extends SessionRecord {
  userName: string;
  userEmail: string;
  role: Role;
  extendedSessionTimeout: boolean;
  organizationName: string | null;
  businessUnitName: string | null;
}

export interface ActiveSessionFilter {
  /** undefined = todas as Organizações (Administrador da Plataforma) */
  organizationId?: string;
  businessUnitId?: string;
  excludeRoles?: Role[];
  userId?: string;
  search?: string;
  page: number;
  pageSize: number;
}

export interface LockedUserRow {
  id: string;
  name: string;
  email: string;
  role: Role;
  organizationId: string | null;
  organizationName: string | null;
  businessUnitId: string | null;
  lockedAt: Date;
  lockedReason: string | null;
}

export interface ResetTokenRecord {
  id: string;
  userId: string;
  expiresAt: Date;
  usedAt: Date | null;
}

export interface ISecurityRepository {
  // Definições globais (PlatformSettings, linha única)
  getSettings(): Promise<SecuritySettings>;
  updateSettings(changes: Partial<SecuritySettings>, updatedById: string): Promise<SecuritySettings>;

  // Utilizadores
  findUserById(id: string): Promise<SecurityUser | null>;
  findUserByEmail(email: string): Promise<SecurityUser | null>;
  updateUser(id: string, changes: SecurityUserChanges): Promise<void>;
  listLockedUsers(filter: { organizationId?: string; businessUnitId?: string; roles?: Role[] }): Promise<LockedUserRow[]>;

  // Sessões
  createSession(session: Omit<SessionRecord, 'endedAt' | 'endReason' | 'lastActivityAt'>): Promise<void>;
  findSession(id: string): Promise<SessionWithUser | null>;
  touchSession(id: string, at: Date): Promise<void>;
  /** Termina a sessão se ainda estiver ativa; false se já tinha terminado. */
  endSession(id: string, reason: SessionEndReason, endedById?: string | null): Promise<boolean>;
  /** Termina as sessões ativas do utilizador (exceto `exceptId`) e devolve as que terminou. */
  endUserSessions(userId: string, reason: SessionEndReason, options?: { exceptId?: string; endedById?: string | null }): Promise<SessionRecord[]>;
  listUserSessions(userId: string, page: number, pageSize: number): Promise<{ items: SessionRecord[]; total: number }>;
  listActiveSessions(filter: ActiveSessionFilter): Promise<{ items: ActiveSessionRow[]; total: number }>;
  /** Sessões por terminar com a última atividade anterior a `idleBefore` (ou já expiradas). */
  findStaleSessions(now: Date, limit: number): Promise<SessionWithUser[]>;

  // Tokens de redefinição de password
  createResetToken(token: { userId: string; tokenHash: string; expiresAt: Date; ip: string | null }): Promise<void>;
  countResetTokensSince(userId: string, since: Date): Promise<number>;
  findResetToken(tokenHash: string): Promise<ResetTokenRecord | null>;
  /** Marca como usado (atómico); false se já tinha sido usado. */
  consumeResetToken(id: string, at: Date): Promise<boolean>;
}
