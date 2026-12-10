import { Inject, Injectable } from '@nestjs/common';
import { AUDIT_LOG, AuditSeverity, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { IPasswordHasher, PASSWORD_HASHER } from '@/shared/application/ports/security.port';
import { normalizeEmail } from '@/modules/users/domain/user.entity';
import {
  AccountLockedError,
  InvalidCredentialsError,
  OrganizationInactiveError,
  TwoFactorLockedError,
} from '../../domain/auth.errors';
import { isTwoFactorLocked, isTwoFactorRequired, registerFailedLogin } from '../../domain/security-policy';
import { ISecurityRepository, SECURITY_REPOSITORY, SecurityUser } from '../../domain/security-repository.interface';
import { SecurityMailer } from '../../infrastructure/security-mailer';
import { LoginDto, LoginResultDto } from '../dtos/auth.dtos';
import { ACCESS_TOKEN_ISSUER, IAccessTokenIssuer, ISessionReader, SESSION_READER } from '../ports/session.ports';
import { SessionIssuer } from '../session-issuer.service';

export type LoginFailureType =
  | 'UNKNOWN_USER'
  | 'INVALID_PASSWORD'
  | 'ACCOUNT_LOCKED'
  | 'ACCOUNT_INACTIVE'
  | 'ACCOUNT_PENDING_ACTIVATION'
  | 'ORGANIZATION_INACTIVE'
  | 'TWO_FACTOR_LOCKED';

/**
 * Login com email e password (UC-A01 passos 1–3). Com 2FA ativo ou obrigatório devolve um
 * desafio de 5 minutos em vez do token; conta as falhas consecutivas e bloqueia a conta (UC-A04).
 *
 * A mensagem "conta bloqueada" só é mostrada quando a password está correta: com uma password
 * errada a resposta é sempre a genérica, para não revelar a existência nem o estado da conta.
 */
@Injectable()
export class LoginUseCase {
  constructor(
    @Inject(SECURITY_REPOSITORY) private readonly security: ISecurityRepository,
    @Inject(PASSWORD_HASHER) private readonly hasher: IPasswordHasher,
    @Inject(ACCESS_TOKEN_ISSUER) private readonly tokens: IAccessTokenIssuer,
    @Inject(SESSION_READER) private readonly sessions: ISessionReader,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
    private readonly issuer: SessionIssuer,
    private readonly mail: SecurityMailer,
  ) {}

  async execute(dto: LoginDto): Promise<LoginResultDto> {
    let email: string;
    try {
      email = normalizeEmail(dto.email);
    } catch {
      throw new InvalidCredentialsError();
    }
    const user = await this.security.findUserByEmail(email);
    if (!user) {
      await this.failed(null, email, 'UNKNOWN_USER');
      throw new InvalidCredentialsError();
    }

    const passwordOk = !!user.passwordHash && (await this.hasher.compare(dto.password, user.passwordHash));

    if (user.lockedAt) {
      await this.failed(user, email, 'ACCOUNT_LOCKED', 'MEDIUM', { passwordCorrect: passwordOk });
      if (passwordOk) throw new AccountLockedError();
      throw new InvalidCredentialsError();
    }
    if (user.status !== 'ACTIVE') {
      await this.failed(user, email, user.status === 'INACTIVE' ? 'ACCOUNT_INACTIVE' : 'ACCOUNT_PENDING_ACTIVATION');
      throw new InvalidCredentialsError();
    }
    if (!passwordOk) {
      await this.registerFailure(user);
      throw new InvalidCredentialsError();
    }
    if (!(await this.sessions.loadAuthContext(user.id))) {
      await this.failed(user, email, 'ORGANIZATION_INACTIVE');
      throw new OrganizationInactiveError();
    }

    const settings = await this.security.getSettings();
    const required = isTwoFactorRequired({
      role: user.role,
      twoFactorEnabled: user.twoFactorEnabled,
      organizationRequiresTwoFactor: user.organizationRequiresTwoFactor,
      platformRequiresTwoFactor: settings.requireTwoFactorPlatformAdmins,
    });
    if (!required) return this.issuer.start(user, null);

    // Password correta: o contador de falhas recomeça mesmo que o 2FA ainda falte.
    if (user.failedLoginCount > 0) await this.security.updateUser(user.id, { failedLoginCount: 0, lastFailedLoginAt: null });
    if (isTwoFactorLocked(user.twoFactorLockedUntil) && user.twoFactorLockedUntil) {
      await this.failed(user, email, 'TWO_FACTOR_LOCKED', 'MEDIUM', { lockedUntil: user.twoFactorLockedUntil });
      throw new TwoFactorLockedError(user.twoFactorLockedUntil);
    }
    const { challengeToken, expiresInSeconds } = await this.tokens.issueMfaChallenge(user.id);
    return { twoFactorRequired: true, setupRequired: !user.twoFactorEnabled, challengeToken, challengeExpiresIn: expiresInSeconds };
  }

  /** UC-A04 — falha consecutiva; ao atingir o limite bloqueia a conta, termina as sessões e avisa o utilizador. */
  private async registerFailure(user: SecurityUser): Promise<void> {
    const settings = await this.security.getSettings();
    const next = registerFailedLogin(user, settings);
    if (!next.lock) {
      await this.security.updateUser(user.id, { failedLoginCount: next.failedLoginCount, lastFailedLoginAt: next.lastFailedLoginAt });
      await this.failed(user, user.email, 'INVALID_PASSWORD', next.failedLoginCount >= 3 ? 'MEDIUM' : 'LOW', {
        consecutiveFailures: next.failedLoginCount,
        maxFailedLogins: settings.maxFailedLogins,
      });
      return;
    }

    const now = next.lastFailedLoginAt;
    await this.security.updateUser(user.id, {
      failedLoginCount: next.failedLoginCount,
      lastFailedLoginAt: now,
      lockedAt: now,
      lockedReason: `${next.failedLoginCount} tentativas de login falhadas consecutivas`,
    });
    await this.failed(user, user.email, 'INVALID_PASSWORD', 'MEDIUM', {
      consecutiveFailures: next.failedLoginCount,
      maxFailedLogins: settings.maxFailedLogins,
    });
    const ended = await this.security.endUserSessions(user.id, 'ACCOUNT_LOCKED');
    await this.audit.record({
      organizationId: user.organizationId,
      userId: user.id,
      userEmail: user.email,
      action: 'ACCOUNT_LOCKED',
      entityType: 'User',
      entityId: user.id,
      severity: 'HIGH',
      details: { reason: 'FAILED_LOGINS', failedAttempts: next.failedLoginCount, sessionsEnded: ended.length },
    });
    await this.mail.accountLocked(user, now, next.failedLoginCount);
  }

  private failed(
    user: SecurityUser | null,
    email: string,
    failureType: LoginFailureType,
    severity: AuditSeverity = 'LOW',
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    return this.audit.record({
      organizationId: user?.organizationId ?? null,
      userId: user?.id ?? null,
      userEmail: email,
      action: 'LOGIN_FAILED',
      entityType: 'User',
      entityId: user?.id ?? null,
      result: 'FAILED',
      severity,
      details: { failureType, ...extra },
    });
  }
}
