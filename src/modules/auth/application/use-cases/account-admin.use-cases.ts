import { Inject, Injectable } from '@nestjs/common';
import { AUDIT_LOG, AuditEntry, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { AuthContext } from '@/shared/domain/auth-context';
import { AccessDeniedError, EntityNotFoundError } from '@/shared/domain/errors/domain.error';
import {
  AccountNotLockedError,
  CannotResetOwnTwoFactorError,
  CannotUnlockSelfError,
  TwoFactorNotEnabledError,
} from '../../domain/auth.errors';
import { canAdministerUser } from '../../domain/security-policy';
import { ISecurityRepository, LockedUserRow, SECURITY_REPOSITORY, SecurityUser } from '../../domain/security-repository.interface';
import { SecurityMailer } from '../../infrastructure/security-mailer';

/**
 * UC-A04 — Desbloqueio de conta pelo Admin (motivo obrigatório, nunca a própria conta) e
 * reposição do 2FA (perda do telemóvel). Ver `canAdministerUser` para o âmbito de cada Admin.
 */
@Injectable()
export class AccountAdminUseCases {
  constructor(
    @Inject(SECURITY_REPOSITORY) private readonly security: ISecurityRepository,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
    private readonly mail: SecurityMailer,
  ) {}

  async unlock(actor: AuthContext, userId: string, reason: string): Promise<void> {
    const target = await this.security.findUserById(userId);
    if (!target) throw new EntityNotFoundError('User', userId);
    if (target.id === actor.userId) {
      // UC-A04 2.4 / UC-A05 1.3.1 — tentativa proibida, registada como evento crítico.
      await this.audit.record({
        organizationId: target.organizationId,
        userId: actor.userId,
        action: 'SELF_UNLOCK_ATTEMPT',
        entityType: 'User',
        entityId: target.id,
        result: 'FAILED',
        severity: 'HIGH',
        details: { reason },
      });
      throw new CannotUnlockSelfError();
    }
    this.assertScope(actor, target);
    if (!target.lockedAt) throw new AccountNotLockedError();

    const now = new Date();
    await this.security.updateUser(target.id, { lockedAt: null, lockedReason: null, failedLoginCount: 0, lastFailedLoginAt: null });
    await this.record(actor, target, {
      userId: actor.userId,
      action: 'ACCOUNT_UNLOCKED',
      entityType: 'User',
      entityId: target.id,
      severity: 'MEDIUM',
      before: { lockedAt: target.lockedAt, lockedReason: target.lockedReason },
      details: { reason, targetEmail: target.email },
    });
    await this.mail.accountUnlocked(target, now, actor.name);
  }

  async resetTwoFactor(actor: AuthContext, userId: string, reason: string): Promise<void> {
    const target = await this.security.findUserById(userId);
    if (!target) throw new EntityNotFoundError('User', userId);
    if (target.id === actor.userId) throw new CannotResetOwnTwoFactorError();
    this.assertScope(actor, target);
    if (!target.twoFactorEnabled && !target.twoFactorPendingSecret && !target.twoFactorLockedUntil) throw new TwoFactorNotEnabledError();

    await this.security.updateUser(target.id, {
      twoFactorEnabled: false,
      twoFactorSecret: null,
      twoFactorPendingSecret: null,
      twoFactorEnabledAt: null,
      twoFactorRecoveryCodes: [],
      twoFactorFailedCount: 0,
      twoFactorLockedUntil: null,
    });
    await this.record(actor, target, {
      userId: actor.userId,
      action: 'TWO_FACTOR_RESET',
      entityType: 'User',
      entityId: target.id,
      severity: 'HIGH',
      details: { reason, targetEmail: target.email, wasEnabled: target.twoFactorEnabled },
    });
    await this.mail.twoFactorReset(target, new Date(), actor.name);
  }

  /** Contas bloqueadas no âmbito do Admin (a plataforma vê Super Admins e Administradores da Plataforma). */
  async listLocked(actor: AuthContext): Promise<LockedUserRow[]> {
    if (actor.role === 'PLATFORM_ADMIN') return this.security.listLockedUsers({ roles: ['SUPER_ADMIN', 'PLATFORM_ADMIN'] });
    if (actor.role === 'SUPER_ADMIN') return this.security.listLockedUsers({ organizationId: actor.organizationId ?? '__none__' });
    if (actor.role === 'BU_ADMIN') {
      const rows = await this.security.listLockedUsers({
        organizationId: actor.organizationId ?? '__none__',
        businessUnitId: actor.businessUnitId ?? '__none__',
      });
      return rows.filter((r) => r.role !== 'SUPER_ADMIN');
    }
    throw new AccessDeniedError();
  }

  private assertScope(actor: AuthContext, target: SecurityUser): void {
    if (actor.role !== 'PLATFORM_ADMIN' && target.organizationId !== actor.organizationId) throw new EntityNotFoundError('User', target.id);
    if (!canAdministerUser(actor, target)) throw new AccessDeniedError('Não pode gerir a segurança deste utilizador');
  }

  private async record(actor: AuthContext, target: SecurityUser, entry: Omit<AuditEntry, 'organizationId'>): Promise<void> {
    await this.audit.record({ ...entry, organizationId: target.organizationId });
    if (actor.role === 'PLATFORM_ADMIN' && target.organizationId) await this.audit.record({ ...entry, organizationId: null });
  }
}
