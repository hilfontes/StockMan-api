import { Inject, Injectable } from '@nestjs/common';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { IPasswordHasher, ITokenGenerator, PASSWORD_HASHER, TOKEN_GENERATOR } from '@/shared/application/ports/security.port';
import { AuthContext } from '@/shared/domain/auth-context';
import { EntityNotFoundError, InvalidDataError } from '@/shared/domain/errors/domain.error';
import { RequestContext } from '@/shared/infrastructure/request-context/request-context';
import { normalizeEmail } from '@/modules/users/domain/user.entity';
import {
  assertStrongPassword,
  CurrentPasswordIncorrectError,
  ResetTokenExpiredError,
  ResetTokenInvalidError,
  ResetTokenUsedError,
} from '../../domain/auth.errors';
import {
  canRequestPasswordReset,
  checkResetToken,
  RESET_TOKEN_TTL_MINUTES,
  ResetTokenStatus,
} from '../../domain/security-policy';
import { ISecurityRepository, ResetTokenRecord, SECURITY_REPOSITORY } from '../../domain/security-repository.interface';
import { SecurityMailer } from '../../infrastructure/security-mailer';
import { ChangePasswordDto, ForgotPasswordDto, ResetPasswordDto } from '../dtos/auth.dtos';

const GENERIC_FORGOT_MESSAGE = `Se o email estiver registado, receberá um link para redefinir a password. O link é válido durante ${RESET_TOKEN_TTL_MINUTES} minutos.`;

/**
 * UC-A02 — Recuperação de password por email e alteração no perfil.
 *
 * A redefinição NÃO remove um bloqueio de conta (UC-A04 1.3: só um Admin desbloqueia): a password
 * é alterada, mas a conta continua bloqueada até ao desbloqueio — a resposta indica-o.
 */
@Injectable()
export class PasswordUseCases {
  constructor(
    @Inject(SECURITY_REPOSITORY) private readonly security: ISecurityRepository,
    @Inject(TOKEN_GENERATOR) private readonly tokens: ITokenGenerator,
    @Inject(PASSWORD_HASHER) private readonly hasher: IPasswordHasher,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
    private readonly mail: SecurityMailer,
  ) {}

  /** Resposta sempre genérica (sem enumeração de utilizadores); no máximo 3 pedidos por email por hora. */
  async forgot(dto: ForgotPasswordDto): Promise<{ message: string }> {
    let email: string;
    try {
      email = normalizeEmail(dto.email);
    } catch {
      return { message: GENERIC_FORGOT_MESSAGE };
    }
    const user = await this.security.findUserByEmail(email);
    if (!user || user.status !== 'ACTIVE') {
      await this.audit.record({
        organizationId: user?.organizationId ?? null,
        userId: user?.id ?? null,
        userEmail: email,
        action: 'PASSWORD_RESET_REQUESTED',
        entityType: 'User',
        entityId: user?.id ?? null,
        result: 'FAILED',
        details: { failureType: user ? 'ACCOUNT_NOT_ACTIVE' : 'UNKNOWN_EMAIL' },
      });
      return { message: GENERIC_FORGOT_MESSAGE };
    }

    const now = new Date();
    const recent = await this.security.countResetTokensSince(user.id, new Date(now.getTime() - 60 * 60_000));
    if (!canRequestPasswordReset(recent)) {
      await this.audit.record({
        organizationId: user.organizationId,
        userId: user.id,
        userEmail: email,
        action: 'PASSWORD_RESET_REQUESTED',
        entityType: 'User',
        entityId: user.id,
        result: 'FAILED',
        severity: 'MEDIUM',
        details: { failureType: 'RATE_LIMITED', requestsInLastHour: recent },
      });
      return { message: GENERIC_FORGOT_MESSAGE };
    }

    const { token, hash } = this.tokens.generate();
    await this.security.createResetToken({
      userId: user.id,
      tokenHash: hash,
      expiresAt: new Date(now.getTime() + RESET_TOKEN_TTL_MINUTES * 60_000),
      ip: RequestContext.current()?.ip ?? null,
    });
    await this.audit.record({
      organizationId: user.organizationId,
      userId: user.id,
      userEmail: email,
      action: 'PASSWORD_RESET_REQUESTED',
      entityType: 'User',
      entityId: user.id,
      details: { expiresInMinutes: RESET_TOKEN_TTL_MINUTES },
    });
    await this.mail.passwordReset(user, token);
    return { message: GENERIC_FORGOT_MESSAGE };
  }

  /** UC-A02 passo 7 — validação ao abrir o link (não consome o token). */
  async validate(token: string): Promise<{ status: ResetTokenStatus; expiresAt: Date | null }> {
    const record = await this.security.findResetToken(this.tokens.hash(token));
    const status = await this.statusOf(record, 'VALIDATE');
    return { status, expiresAt: status === 'VALID' && record ? record.expiresAt : null };
  }

  /** UC-A02 passos 9–13. */
  async reset(dto: ResetPasswordDto): Promise<{ email: string; locked: boolean }> {
    const record = await this.security.findResetToken(this.tokens.hash(dto.token));
    const status = await this.statusOf(record, 'RESET');
    throwFor(status);
    assertStrongPassword(dto.password);

    const user = record ? await this.security.findUserById(record.userId) : null;
    if (!record || !user || user.status !== 'ACTIVE') throw new ResetTokenInvalidError();
    const now = new Date();
    if (!(await this.security.consumeResetToken(record.id, now))) {
      await this.auditToken('USED', record, 'RESET');
      throw new ResetTokenUsedError();
    }

    await this.security.updateUser(user.id, {
      passwordHash: await this.hasher.hash(dto.password),
      passwordChangedAt: now,
      ...(user.lockedAt ? {} : { failedLoginCount: 0, lastFailedLoginAt: null }),
    });
    const ended = await this.security.endUserSessions(user.id, 'PASSWORD_CHANGED');
    await this.audit.record({
      organizationId: user.organizationId,
      userId: user.id,
      userEmail: user.email,
      action: 'PASSWORD_CHANGED',
      entityType: 'User',
      entityId: user.id,
      severity: 'MEDIUM',
      details: { method: 'RESET', sessionsEnded: ended.length, accountLocked: !!user.lockedAt },
    });
    await this.mail.passwordChanged(user, now, 'RESET');
    return { email: user.email, locked: !!user.lockedAt };
  }

  /** "Alterar password" no perfil: exige a password atual; termina as outras sessões. */
  async change(actor: AuthContext, dto: ChangePasswordDto): Promise<void> {
    const user = await this.security.findUserById(actor.userId);
    if (!user) throw new EntityNotFoundError('User', actor.userId);
    if (!user.passwordHash || !(await this.hasher.compare(dto.currentPassword, user.passwordHash))) {
      await this.audit.record({
        organizationId: user.organizationId,
        userId: user.id,
        action: 'PASSWORD_CHANGED',
        entityType: 'User',
        entityId: user.id,
        result: 'FAILED',
        severity: 'MEDIUM',
        details: { method: 'SELF', failureType: 'CURRENT_PASSWORD_INCORRECT' },
      });
      throw new CurrentPasswordIncorrectError();
    }
    assertStrongPassword(dto.newPassword);
    if (dto.newPassword === dto.currentPassword) {
      throw new InvalidDataError('A nova password tem de ser diferente da atual', 'PASSWORD_UNCHANGED');
    }

    const now = new Date();
    await this.security.updateUser(user.id, { passwordHash: await this.hasher.hash(dto.newPassword), passwordChangedAt: now });
    const ended = await this.security.endUserSessions(user.id, 'PASSWORD_CHANGED', { exceptId: actor.sessionId });
    await this.audit.record({
      organizationId: user.organizationId,
      userId: user.id,
      action: 'PASSWORD_CHANGED',
      entityType: 'User',
      entityId: user.id,
      severity: 'MEDIUM',
      details: { method: 'SELF', otherSessionsEnded: ended.length },
    });
    await this.mail.passwordChanged(user, now, 'SELF');
  }

  /** Estado do token; links usados, inválidos ou expirados ficam na auditoria (critério 1.4). */
  private async statusOf(record: ResetTokenRecord | null, stage: 'VALIDATE' | 'RESET'): Promise<ResetTokenStatus> {
    const status = checkResetToken(record);
    if (status !== 'VALID') await this.auditToken(status, record, stage);
    return status;
  }

  private async auditToken(status: Exclude<ResetTokenStatus, 'VALID'>, record: ResetTokenRecord | null, stage: string): Promise<void> {
    const user = record ? await this.security.findUserById(record.userId) : null;
    const action =
      status === 'USED' ? 'PASSWORD_RESET_TOKEN_REUSED' : status === 'EXPIRED' ? 'PASSWORD_RESET_TOKEN_EXPIRED' : 'PASSWORD_RESET_TOKEN_INVALID';
    await this.audit.record({
      organizationId: user?.organizationId ?? null,
      userId: user?.id ?? null,
      userEmail: user?.email ?? null,
      action,
      entityType: 'PasswordResetToken',
      entityId: record?.id ?? null,
      result: 'FAILED',
      severity: status === 'EXPIRED' ? 'MEDIUM' : 'HIGH',
      details: { stage, tokenCreatedFor: user?.email ?? null, usedAt: record?.usedAt ?? null, expiresAt: record?.expiresAt ?? null },
    });
  }
}

function throwFor(status: ResetTokenStatus): void {
  if (status === 'USED') throw new ResetTokenUsedError();
  if (status === 'EXPIRED') throw new ResetTokenExpiredError();
  if (status === 'INVALID') throw new ResetTokenInvalidError();
}
