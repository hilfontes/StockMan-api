import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { RequestContext } from '@/shared/infrastructure/request-context/request-context';
import { TwoFactorMethod } from '../domain/security-policy';
import { ISecurityRepository, SECURITY_REPOSITORY, SecurityUser } from '../domain/security-repository.interface';
import { SecurityMailer } from '../infrastructure/security-mailer';
import { LoginResponseDto } from './dtos/auth.dtos';
import { ACCESS_TOKEN_ISSUER, IAccessTokenIssuer } from './ports/session.ports';

/**
 * Último passo de um login bem-sucedido (com ou sem 2FA): política de sessão única, registo da
 * sessão no servidor (UC-A03 passo 2), emissão do JWT com o `sid` e auditoria.
 */
@Injectable()
export class SessionIssuer {
  constructor(
    @Inject(SECURITY_REPOSITORY) private readonly security: ISecurityRepository,
    @Inject(ACCESS_TOKEN_ISSUER) private readonly tokens: IAccessTokenIssuer,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
    private readonly mail: SecurityMailer,
  ) {}

  async start(user: SecurityUser, twoFactorMethod: TwoFactorMethod | null): Promise<LoginResponseDto> {
    const now = new Date();
    const context = RequestContext.current();
    const settings = await this.security.getSettings();

    // UC-A03 2.2 — sessão única: a nova sessão termina as anteriores.
    let previousSessionEnded = false;
    if (settings.singleSessionPerUser) {
      const ended = await this.security.endUserSessions(user.id, 'SUPERSEDED');
      for (const session of ended) {
        await this.audit.record({
          organizationId: user.organizationId,
          userId: user.id,
          userEmail: user.email,
          action: 'SESSION_SUPERSEDED',
          entityType: 'UserSession',
          entityId: session.id,
          sessionId: session.id,
          severity: 'MEDIUM',
          details: { reason: 'SUPERSEDED', previousIp: session.ip, previousUserAgent: session.userAgent, startedAt: session.createdAt },
        });
      }
      previousSessionEnded = ended.length > 0;
      if (previousSessionEnded) void this.mail.sessionSuperseded(user, now, context?.ip ?? null, context?.userAgent ?? null);
    }

    const sessionId = randomUUID();
    const { accessToken, expiresIn, expiresAt } = await this.tokens.issue({
      sub: user.id,
      org: user.organizationId,
      role: user.role,
      sid: sessionId,
    });
    await this.security.createSession({
      id: sessionId,
      userId: user.id,
      organizationId: user.organizationId,
      createdAt: now,
      expiresAt,
      ip: context?.ip ?? null,
      userAgent: context?.userAgent ?? null,
      twoFactorMethod,
    });
    await this.security.updateUser(user.id, {
      lastLoginAt: now,
      failedLoginCount: 0,
      lastFailedLoginAt: null,
      twoFactorFailedCount: 0,
    });
    await this.audit.record({
      organizationId: user.organizationId,
      userId: user.id,
      userEmail: user.email,
      action: 'LOGIN_SUCCEEDED',
      entityType: 'User',
      entityId: user.id,
      sessionId,
      details: { twoFactorMethod, previousSessionEnded },
    });
    return { accessToken, expiresIn, userId: user.id, role: user.role, sessionId, previousSessionEnded };
  }
}
