import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { SessionEndedError, SessionRejection } from '../domain/auth.errors';
import { checkSession, idleMinutesFor, shouldTouchActivity } from '../domain/security-policy';
import {
  ISecurityRepository,
  SECURITY_REPOSITORY,
  SessionEndReason,
  SessionWithUser,
} from '../domain/security-repository.interface';
import { AccessTokenPayload } from './ports/session.ports';

const REJECTION_BY_END_REASON: Record<SessionEndReason, SessionRejection> = {
  LOGOUT: 'ENDED',
  IDLE_TIMEOUT: 'IDLE_TIMEOUT',
  EXPIRED: 'EXPIRED',
  SUPERSEDED: 'SUPERSEDED',
  FORCED_BY_ADMIN: 'FORCED_BY_ADMIN',
  PASSWORD_CHANGED: 'PASSWORD_CHANGED',
  ACCOUNT_LOCKED: 'ACCOUNT_LOCKED',
  ACCOUNT_DISABLED: 'ENDED',
};

/**
 * UC-A03 — Validação da sessão no servidor em cada pedido (invalidação ativa, RNF 1.3):
 * terminada, expirada ou inativa há mais de `idle + aviso` minutos → 401 com o motivo.
 * Uma tarefa agendada fecha (e audita) as sessões abandonadas.
 */
@Injectable()
export class SessionGuardService {
  private readonly logger = new Logger(SessionGuardService.name);
  private sweeping = false;

  constructor(
    @Inject(SECURITY_REPOSITORY) private readonly security: ISecurityRepository,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
  ) {}

  async validate(payload: AccessTokenPayload): Promise<void> {
    if (!payload?.sid || payload.purpose) throw new SessionEndedError('INVALID');
    const session = await this.security.findSession(payload.sid);
    if (!session || session.userId !== payload.sub) throw new SessionEndedError('INVALID');
    if (session.endedAt) throw new SessionEndedError(session.endReason ? REJECTION_BY_END_REASON[session.endReason] : 'ENDED');

    const now = new Date();
    const state = await this.evaluate(session, now);
    if (state === 'EXPIRED' || state === 'IDLE_TIMEOUT') {
      await this.expire(session, state);
      throw new SessionEndedError(state);
    }
    if (shouldTouchActivity(session.lastActivityAt, now)) await this.security.touchSession(session.id, now);
  }

  private async evaluate(session: SessionWithUser, now: Date) {
    const settings = await this.security.getSettings();
    return checkSession(session, idleMinutesFor(settings, session.extendedSessionTimeout), settings.sessionWarningMinutes, now);
  }

  private async expire(session: SessionWithUser, reason: 'EXPIRED' | 'IDLE_TIMEOUT'): Promise<void> {
    if (!(await this.security.endSession(session.id, reason))) return;
    await this.audit.record({
      organizationId: session.organizationId,
      userId: session.userId,
      userEmail: session.userEmail,
      action: 'LOGOUT',
      entityType: 'UserSession',
      entityId: session.id,
      sessionId: session.id,
      details: { reason, lastActivityAt: session.lastActivityAt, startedAt: session.createdAt },
    });
  }

  /** Sessões abandonadas (browser fechado): logout por inatividade/expiração registado na auditoria. */
  @Cron(CronExpression.EVERY_5_MINUTES, { name: 'session-sweeper' })
  async sweep(): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const now = new Date();
      const candidates = await this.security.findStaleSessions(now, 500);
      for (const session of candidates) {
        const state = await this.evaluate(session, now);
        if (state === 'EXPIRED' || state === 'IDLE_TIMEOUT') await this.expire(session, state);
      }
    } catch (error: unknown) {
      this.logger.error('Falha ao fechar sessões inativas', error instanceof Error ? error.stack : String(error));
    } finally {
      this.sweeping = false;
    }
  }
}
