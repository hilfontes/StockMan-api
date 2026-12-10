import { Inject, Injectable } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { IPasswordHasher, ITokenGenerator, PASSWORD_HASHER, TOKEN_GENERATOR } from '@/shared/application/ports/security.port';
import { AuthContext } from '@/shared/domain/auth-context';
import { EntityNotFoundError } from '@/shared/domain/errors/domain.error';
import { SecretBox } from '@/shared/infrastructure/security/secret-box';
import {
  AccountLockedError,
  CurrentPasswordIncorrectError,
  InvalidMfaChallengeError,
  InvalidTwoFactorCodeError,
  OrganizationInactiveError,
  TwoFactorAlreadyEnabledError,
  TwoFactorLockedError,
  TwoFactorMandatoryError,
  TwoFactorNotEnabledError,
  TwoFactorSetupRequiredError,
} from '../../domain/auth.errors';
import {
  detectTwoFactorMethod,
  isTwoFactorLocked,
  isTwoFactorMandatory,
  normalizeRecoveryCode,
  RECOVERY_CODE_COUNT,
  registerTwoFactorFailure,
  TwoFactorMethod,
} from '../../domain/security-policy';
import { ISecurityRepository, SECURITY_REPOSITORY, SecurityUser } from '../../domain/security-repository.interface';
import { SecurityMailer } from '../../infrastructure/security-mailer';
import {
  DisableTwoFactorDto,
  LoginResponseDto,
  MfaChallengeDto,
  MfaVerifyDto,
  TwoFactorSetupResponseDto,
} from '../dtos/auth.dtos';
import {
  ACCESS_TOKEN_ISSUER,
  IAccessTokenIssuer,
  ISessionReader,
  ITotpProvider,
  SESSION_READER,
  TOTP_PROVIDER,
} from '../ports/session.ports';
import { SessionIssuer } from '../session-issuer.service';

/** Sem caracteres ambíguos (0/O, 1/I/L): 32 símbolos → 40 bits por código. */
const RECOVERY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export interface TwoFactorStatus {
  enabled: boolean;
  /** Imposto pela Organização / plataforma — não pode ser desativado */
  mandatory: boolean;
  enabledAt: Date | null;
  recoveryCodesRemaining: number;
  lockedUntil: Date | null;
  passwordChangedAt: Date | null;
}

/**
 * UC-A01 — Verificação em dois passos (TOTP). Os segredos ficam cifrados (SecretBox); os códigos
 * de recuperação (uso único) são guardados como hash SHA-256 — têm 40 bits de entropia, pelo que
 * um hash lento não acrescenta proteção relevante e evitaria 10 comparações bcrypt por login.
 */
@Injectable()
export class TwoFactorUseCases {
  constructor(
    @Inject(SECURITY_REPOSITORY) private readonly security: ISecurityRepository,
    @Inject(ACCESS_TOKEN_ISSUER) private readonly tokens: IAccessTokenIssuer,
    @Inject(TOTP_PROVIDER) private readonly totp: ITotpProvider,
    @Inject(PASSWORD_HASHER) private readonly hasher: IPasswordHasher,
    @Inject(TOKEN_GENERATOR) private readonly hashes: ITokenGenerator,
    @Inject(SESSION_READER) private readonly sessions: ISessionReader,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
    private readonly box: SecretBox,
    private readonly issuer: SessionIssuer,
    private readonly mail: SecurityMailer,
  ) {}

  // ── Passo 2FA do login ───────────────────────────────────────────────────────

  /** UC-A01 passos 5–8: código TOTP ou de recuperação → sessão. */
  async verifyLogin(dto: MfaVerifyDto): Promise<LoginResponseDto> {
    const user = await this.challengeUser(dto.challengeToken);
    if (!user.twoFactorEnabled || !user.twoFactorSecret) throw new TwoFactorSetupRequiredError();
    this.assertNotLocked(user);

    const { method, remainingCodes } = await this.checkCode(user, dto.code, 'LOGIN');
    if (remainingCodes) await this.security.updateUser(user.id, { twoFactorRecoveryCodes: remainingCodes });
    await this.succeeded(user, method, 'LOGIN');
    const result = await this.issuer.start(user, method);
    return remainingCodes ? { ...result, recoveryCodesRemaining: remainingCodes.length } : result;
  }

  /** UC-A01 1.3 — onboarding no primeiro login com 2FA obrigatório: gera o segredo (QR + chave manual). */
  async setupForLogin(dto: MfaChallengeDto): Promise<TwoFactorSetupResponseDto> {
    const user = await this.challengeUser(dto.challengeToken);
    if (user.twoFactorEnabled) throw new TwoFactorAlreadyEnabledError();
    return this.beginSetup(user);
  }

  /** Confirma o onboarding com um código e entra (os códigos de recuperação são mostrados uma vez). */
  async confirmSetupForLogin(dto: MfaVerifyDto): Promise<LoginResponseDto> {
    const user = await this.challengeUser(dto.challengeToken);
    if (user.twoFactorEnabled) throw new TwoFactorAlreadyEnabledError();
    this.assertNotLocked(user);
    const recoveryCodes = await this.completeSetup(user, dto.code);
    const result = await this.issuer.start({ ...user, twoFactorEnabled: true }, 'TOTP');
    return { ...result, recoveryCodes };
  }

  // ── Perfil (utilizador autenticado) ──────────────────────────────────────────

  async status(actor: AuthContext): Promise<TwoFactorStatus> {
    const user = await this.userOf(actor);
    return {
      enabled: user.twoFactorEnabled,
      mandatory: await this.isMandatory(user),
      enabledAt: user.twoFactorEnabledAt,
      recoveryCodesRemaining: user.twoFactorRecoveryCodes.length,
      lockedUntil: isTwoFactorLocked(user.twoFactorLockedUntil) ? user.twoFactorLockedUntil : null,
      passwordChangedAt: user.passwordChangedAt,
    };
  }

  async startEnable(actor: AuthContext): Promise<TwoFactorSetupResponseDto> {
    const user = await this.userOf(actor);
    if (user.twoFactorEnabled) throw new TwoFactorAlreadyEnabledError();
    return this.beginSetup(user);
  }

  async confirmEnable(actor: AuthContext, code: string): Promise<{ recoveryCodes: string[] }> {
    const user = await this.userOf(actor);
    if (user.twoFactorEnabled) throw new TwoFactorAlreadyEnabledError();
    return { recoveryCodes: await this.completeSetup(user, code) };
  }

  /** Desativar exige a password e um código válido; não é permitido quando o 2FA é obrigatório. */
  async disable(actor: AuthContext, dto: DisableTwoFactorDto): Promise<void> {
    const user = await this.userOf(actor);
    if (!user.twoFactorEnabled) throw new TwoFactorNotEnabledError();
    if (await this.isMandatory(user)) throw new TwoFactorMandatoryError();
    await this.assertPassword(user, dto.password, 'TWO_FACTOR_DISABLE');
    this.assertNotLocked(user);
    await this.checkCode(user, dto.code, 'DISABLE');

    const now = new Date();
    await this.security.updateUser(user.id, {
      twoFactorEnabled: false,
      twoFactorSecret: null,
      twoFactorPendingSecret: null,
      twoFactorEnabledAt: null,
      twoFactorRecoveryCodes: [],
      twoFactorFailedCount: 0,
      twoFactorLockedUntil: null,
    });
    await this.audit.record({
      organizationId: user.organizationId,
      userId: user.id,
      action: 'TWO_FACTOR_DISABLED',
      entityType: 'User',
      entityId: user.id,
      severity: 'MEDIUM',
      details: { by: 'SELF' },
    });
    await this.mail.twoFactorDisabled(user, now);
  }

  /** Novos códigos de recuperação (os anteriores deixam de funcionar). */
  async regenerateRecoveryCodes(actor: AuthContext, password: string): Promise<{ recoveryCodes: string[] }> {
    const user = await this.userOf(actor);
    if (!user.twoFactorEnabled) throw new TwoFactorNotEnabledError();
    await this.assertPassword(user, password, 'RECOVERY_CODES');
    const { codes, hashes } = this.generateRecoveryCodes();
    await this.security.updateUser(user.id, { twoFactorRecoveryCodes: hashes });
    await this.audit.record({
      organizationId: user.organizationId,
      userId: user.id,
      action: 'TWO_FACTOR_RECOVERY_CODES_REGENERATED',
      entityType: 'User',
      entityId: user.id,
      severity: 'MEDIUM',
    });
    return { recoveryCodes: codes };
  }

  // ── Interno ──────────────────────────────────────────────────────────────────

  private async challengeUser(challengeToken: string): Promise<SecurityUser> {
    const userId = await this.tokens.verifyMfaChallenge(challengeToken);
    if (!userId) throw new InvalidMfaChallengeError();
    const user = await this.security.findUserById(userId);
    if (!user || user.status !== 'ACTIVE') throw new InvalidMfaChallengeError();
    if (user.lockedAt) throw new AccountLockedError();
    if (!(await this.sessions.loadAuthContext(user.id))) throw new OrganizationInactiveError();
    return user;
  }

  private async userOf(actor: AuthContext): Promise<SecurityUser> {
    const user = await this.security.findUserById(actor.userId);
    if (!user) throw new EntityNotFoundError('User', actor.userId);
    return user;
  }

  private async isMandatory(user: SecurityUser): Promise<boolean> {
    const settings = await this.security.getSettings();
    return isTwoFactorMandatory({
      role: user.role,
      organizationRequiresTwoFactor: user.organizationRequiresTwoFactor,
      platformRequiresTwoFactor: settings.requireTwoFactorPlatformAdmins,
    });
  }

  private assertNotLocked(user: SecurityUser): void {
    if (isTwoFactorLocked(user.twoFactorLockedUntil) && user.twoFactorLockedUntil) throw new TwoFactorLockedError(user.twoFactorLockedUntil);
  }

  private async assertPassword(user: SecurityUser, password: string, operation: string): Promise<void> {
    if (user.passwordHash && (await this.hasher.compare(password, user.passwordHash))) return;
    await this.audit.record({
      organizationId: user.organizationId,
      userId: user.id,
      action: 'PASSWORD_VERIFICATION_FAILED',
      entityType: 'User',
      entityId: user.id,
      result: 'FAILED',
      severity: 'MEDIUM',
      details: { operation },
    });
    throw new CurrentPasswordIncorrectError();
  }

  private async beginSetup(user: SecurityUser): Promise<TwoFactorSetupResponseDto> {
    const secret = this.totp.generateSecret();
    await this.security.updateUser(user.id, { twoFactorPendingSecret: this.box.encrypt(secret) });
    return { secret, otpauthUrl: this.totp.otpauthUrl(user.email, secret), accountName: user.email };
  }

  /** Confirma o segredo pendente com um código e ativa o 2FA; devolve os códigos de recuperação. */
  private async completeSetup(user: SecurityUser, code: string): Promise<string[]> {
    if (!user.twoFactorPendingSecret) throw new TwoFactorSetupRequiredError();
    const secret = this.box.decrypt(user.twoFactorPendingSecret);
    if (!this.totp.verify(code, secret)) {
      // Na configuração o código errado não conta para o bloqueio: o segredo é novo e do próprio utilizador.
      await this.audit.record({
        organizationId: user.organizationId,
        userId: user.id,
        userEmail: user.email,
        action: 'TWO_FACTOR_FAILED',
        entityType: 'User',
        entityId: user.id,
        result: 'FAILED',
        severity: 'LOW',
        details: { method: 'TOTP', stage: 'SETUP' },
      });
      throw new InvalidTwoFactorCodeError();
    }
    const { codes, hashes } = this.generateRecoveryCodes();
    await this.security.updateUser(user.id, {
      twoFactorEnabled: true,
      twoFactorSecret: user.twoFactorPendingSecret,
      twoFactorPendingSecret: null,
      twoFactorEnabledAt: new Date(),
      twoFactorRecoveryCodes: hashes,
      twoFactorFailedCount: 0,
      twoFactorLockedUntil: null,
    });
    await this.audit.record({
      organizationId: user.organizationId,
      userId: user.id,
      userEmail: user.email,
      action: 'TWO_FACTOR_ENABLED',
      entityType: 'User',
      entityId: user.id,
      severity: 'MEDIUM',
      details: { method: 'TOTP' },
    });
    return codes;
  }

  /** Valida o código; à 5.ª falha bloqueia o passo 2FA durante 30 minutos (UC-A01 3.1–3.3). */
  private async checkCode(
    user: SecurityUser,
    code: string,
    stage: 'LOGIN' | 'DISABLE',
  ): Promise<{ method: TwoFactorMethod; remainingCodes: string[] | null }> {
    const method = detectTwoFactorMethod(code);
    if (method === 'TOTP') {
      const secret = user.twoFactorSecret ? this.box.decrypt(user.twoFactorSecret) : null;
      if (secret && this.totp.verify(code, secret)) return { method, remainingCodes: null };
    } else {
      const hash = this.hashes.hash(normalizeRecoveryCode(code));
      const index = user.twoFactorRecoveryCodes.indexOf(hash);
      if (index >= 0) return { method, remainingCodes: user.twoFactorRecoveryCodes.filter((_, i) => i !== index) };
    }

    const next = registerTwoFactorFailure(user.twoFactorFailedCount);
    await this.security.updateUser(user.id, {
      twoFactorFailedCount: next.twoFactorFailedCount,
      twoFactorLockedUntil: next.twoFactorLockedUntil,
    });
    await this.audit.record({
      organizationId: user.organizationId,
      userId: user.id,
      userEmail: user.email,
      action: 'TWO_FACTOR_FAILED',
      entityType: 'User',
      entityId: user.id,
      result: 'FAILED',
      severity: next.twoFactorLockedUntil ? 'HIGH' : 'MEDIUM',
      details: { method, stage, attemptsRemaining: next.attemptsRemaining },
    });
    if (next.twoFactorLockedUntil) {
      await this.audit.record({
        organizationId: user.organizationId,
        userId: user.id,
        userEmail: user.email,
        action: 'TWO_FACTOR_LOCKED',
        entityType: 'User',
        entityId: user.id,
        result: 'FAILED',
        severity: 'HIGH',
        details: { lockedUntil: next.twoFactorLockedUntil, stage },
      });
      throw new TwoFactorLockedError(next.twoFactorLockedUntil);
    }
    throw new InvalidTwoFactorCodeError(next.attemptsRemaining);
  }

  private async succeeded(user: SecurityUser, method: TwoFactorMethod, stage: string): Promise<void> {
    await this.audit.record({
      organizationId: user.organizationId,
      userId: user.id,
      userEmail: user.email,
      action: 'TWO_FACTOR_SUCCEEDED',
      entityType: 'User',
      entityId: user.id,
      details: { method, stage },
    });
  }

  private generateRecoveryCodes(): { codes: string[]; hashes: string[] } {
    const codes: string[] = [];
    while (codes.length < RECOVERY_CODE_COUNT) {
      let raw = '';
      for (let i = 0; i < 8; i++) raw += RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)];
      const code = `${raw.slice(0, 4)}-${raw.slice(4)}`;
      if (!codes.includes(code)) codes.push(code);
    }
    return { codes, hashes: codes.map((c) => this.hashes.hash(normalizeRecoveryCode(c))) };
  }
}
