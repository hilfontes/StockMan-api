import { Inject, Injectable } from '@nestjs/common';
import { Paginated, paginate } from '@/shared/application/dtos/pagination.dto';
import { AUDIT_LOG, AuditEntry, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { AuthContext } from '@/shared/domain/auth-context';
import { AccessDeniedError, BusinessRuleViolationError, EntityNotFoundError, InvalidDataError } from '@/shared/domain/errors/domain.error';
import { CannotEndOwnSessionError } from '../../domain/auth.errors';
import { canAdministerUser, idleMinutesFor, SecuritySettings } from '../../domain/security-policy';
import {
  ActiveSessionFilter,
  ActiveSessionRow,
  ISecurityRepository,
  SECURITY_REPOSITORY,
  SecurityUser,
  SessionRecord,
} from '../../domain/security-repository.interface';
import { SecurityMailer } from '../../infrastructure/security-mailer';
import { ListSessionsQueryDto, UpdatePlatformSettingsDto } from '../dtos/auth.dtos';

export interface MySessionRow extends SessionRecord {
  current: boolean;
  active: boolean;
  durationMinutes: number;
}

export interface ActiveSessionView extends ActiveSessionRow {
  current: boolean;
  /** Sem atividade há mais do que o limite do aviso (o logout está iminente) */
  idle: boolean;
  idleMinutes: number;
}

/** UC-A03 — logout, keep-alive, histórico, sessões ativas (Admin) e definições globais. */
@Injectable()
export class SessionUseCases {
  constructor(
    @Inject(SECURITY_REPOSITORY) private readonly security: ISecurityRepository,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
    private readonly mail: SecurityMailer,
  ) {}

  // ── Utilizador ───────────────────────────────────────────────────────────────

  /** Passo 6 — invalida a sessão atual (manual ou por inatividade detetada no browser). */
  async logout(actor: AuthContext, reason: 'LOGOUT' | 'IDLE_TIMEOUT' = 'LOGOUT'): Promise<void> {
    if (!actor.sessionId) return;
    if (!(await this.security.endSession(actor.sessionId, reason, reason === 'LOGOUT' ? actor.userId : null))) return;
    await this.audit.record({
      organizationId: actor.organizationId,
      userId: actor.userId,
      action: 'LOGOUT',
      entityType: 'UserSession',
      entityId: actor.sessionId,
      details: { reason },
    });
  }

  /** "Manter sessão ativa" / atividade no browser: reinicia o contador de inatividade. */
  async keepAlive(actor: AuthContext): Promise<{ idleMinutes: number; warningMinutes: number; expiresAt: Date | null }> {
    const settings = await this.security.getSettings();
    const session = actor.sessionId ? await this.security.findSession(actor.sessionId) : null;
    if (session) await this.security.touchSession(session.id, new Date());
    return {
      idleMinutes: idleMinutesFor(settings, session?.extendedSessionTimeout ?? false),
      warningMinutes: settings.sessionWarningMinutes,
      expiresAt: session?.expiresAt ?? null,
    };
  }

  /** "As minhas sessões" (critério 3). */
  async mySessions(actor: AuthContext, query: { page: number; pageSize: number }): Promise<Paginated<MySessionRow>> {
    const { items, total } = await this.security.listUserSessions(actor.userId, query.page, query.pageSize);
    const now = Date.now();
    return paginate(
      items.map((s) => {
        const active = !s.endedAt && s.expiresAt.getTime() > now;
        const end = s.endedAt?.getTime() ?? (active ? now : s.expiresAt.getTime());
        return { ...s, current: s.id === actor.sessionId, active, durationMinutes: Math.max(0, Math.round((end - s.createdAt.getTime()) / 60_000)) };
      }),
      total,
      query,
    );
  }

  /** "Terminar as outras sessões". */
  async endOtherSessions(actor: AuthContext): Promise<{ ended: number }> {
    const ended = await this.security.endUserSessions(actor.userId, 'LOGOUT', { exceptId: actor.sessionId, endedById: actor.userId });
    if (ended.length) {
      await this.audit.record({
        organizationId: actor.organizationId,
        userId: actor.userId,
        action: 'LOGOUT',
        entityType: 'User',
        entityId: actor.userId,
        details: { reason: 'END_OTHER_SESSIONS', sessionIds: ended.map((s) => s.id) },
      });
    }
    return { ended: ended.length };
  }

  // ── Administração ────────────────────────────────────────────────────────────

  /** Sessões ativas no âmbito do Admin (critério 4.1.1). */
  async listActive(actor: AuthContext, query: ListSessionsQueryDto): Promise<Paginated<ActiveSessionView>> {
    const filter: ActiveSessionFilter = { search: query.search, userId: query.userId, page: query.page, pageSize: query.pageSize };
    if (actor.role === 'SUPER_ADMIN') {
      filter.organizationId = actor.organizationId ?? '__none__';
      filter.businessUnitId = query.businessUnitId;
    } else if (actor.role === 'BU_ADMIN') {
      if (query.businessUnitId && query.businessUnitId !== actor.businessUnitId) throw new AccessDeniedError();
      filter.organizationId = actor.organizationId ?? '__none__';
      filter.businessUnitId = actor.businessUnitId ?? '__none__';
      filter.excludeRoles = ['SUPER_ADMIN', 'PLATFORM_ADMIN'];
    } else if (actor.role !== 'PLATFORM_ADMIN') {
      throw new AccessDeniedError();
    }
    const settings = await this.security.getSettings();
    const { items, total } = await this.security.listActiveSessions(filter);
    const now = Date.now();
    return paginate(
      items.map((s) => {
        const idleMinutes = idleMinutesFor(settings, s.extendedSessionTimeout);
        return { ...s, current: s.id === actor.sessionId, idle: now - s.lastActivityAt.getTime() > idleMinutes * 60_000, idleMinutes };
      }),
      total,
      query,
    );
  }

  /** Critério 4.1.2 — logout forçado de uma sessão (motivo obrigatório). */
  async forceEnd(actor: AuthContext, sessionId: string, reason: string): Promise<void> {
    const session = await this.security.findSession(sessionId);
    if (!session) throw new EntityNotFoundError('UserSession', sessionId);
    const target = await this.targetOf(actor, session.userId, 'UserSession', sessionId);
    if (session.id === actor.sessionId) throw new CannotEndOwnSessionError();
    if (!(await this.security.endSession(session.id, 'FORCED_BY_ADMIN', actor.userId))) {
      throw new BusinessRuleViolationError('A sessão já tinha terminado', 'SESSION_ALREADY_ENDED');
    }
    await this.recordForAdmin(actor, target, {
      userId: actor.userId,
      action: 'SESSION_FORCED_LOGOUT',
      entityType: 'UserSession',
      entityId: session.id,
      severity: 'MEDIUM',
      details: { reason, targetUserId: target.id, targetEmail: target.email, sessionIds: [session.id] },
    });
    await this.mail.sessionForcedLogout(target, new Date(), actor.name, reason);
  }

  /** Critério 4.1.3 — logout forçado de todas as sessões de um utilizador. */
  async forceEndUser(actor: AuthContext, userId: string, reason: string): Promise<{ ended: number }> {
    const target = await this.targetOf(actor, userId, 'User', userId);
    if (target.id === actor.userId) throw new CannotEndOwnSessionError();
    const ended = await this.security.endUserSessions(target.id, 'FORCED_BY_ADMIN', { endedById: actor.userId });
    if (ended.length === 0) throw new BusinessRuleViolationError('O utilizador não tem sessões ativas', 'NO_ACTIVE_SESSIONS');
    await this.recordForAdmin(actor, target, {
      userId: actor.userId,
      action: 'SESSION_FORCED_LOGOUT',
      entityType: 'User',
      entityId: target.id,
      severity: 'MEDIUM',
      details: { reason, targetUserId: target.id, targetEmail: target.email, sessionIds: ended.map((s) => s.id) },
    });
    await this.mail.sessionForcedLogout(target, new Date(), actor.name, reason);
    return { ended: ended.length };
  }

  // ── Definições globais (Administrador da Plataforma) ─────────────────────────

  getSettings(): Promise<SecuritySettings> {
    return this.security.getSettings();
  }

  async updateSettings(actor: AuthContext, dto: UpdatePlatformSettingsDto): Promise<SecuritySettings> {
    const before = await this.security.getSettings();
    const next = { ...before, ...dto };
    if (next.sessionWarningMinutes >= next.sessionIdleMinutes) {
      throw new InvalidDataError('O aviso tem de ser mostrado antes do fim do tempo de inatividade', 'INVALID_SESSION_WARNING');
    }
    if (next.sessionIdleMinutesExtended < next.sessionIdleMinutes) {
      throw new InvalidDataError('O timeout alargado não pode ser inferior ao timeout padrão', 'INVALID_EXTENDED_TIMEOUT');
    }
    const after = await this.security.updateSettings(dto, actor.userId);
    const changed = Object.keys(dto).filter((k) => before[k as keyof SecuritySettings] !== after[k as keyof SecuritySettings]);
    if (changed.length) {
      await this.audit.record({
        organizationId: null,
        userId: actor.userId,
        action: 'SECURITY_SETTINGS_CHANGED',
        entityType: 'PlatformSettings',
        entityId: '1',
        severity: 'HIGH',
        before,
        after,
        details: { changed },
      });
    }
    return after;
  }

  // ── Interno ──────────────────────────────────────────────────────────────────

  private async targetOf(actor: AuthContext, userId: string, entity: string, id: string): Promise<SecurityUser> {
    const target = await this.security.findUserById(userId);
    if (!target) throw new EntityNotFoundError(entity, id);
    if (actor.role !== 'PLATFORM_ADMIN' && target.organizationId !== actor.organizationId) throw new EntityNotFoundError(entity, id);
    if (target.id !== actor.userId && !canAdministerUser(actor, target)) {
      throw new AccessDeniedError('Não pode gerir as sessões deste utilizador');
    }
    return target;
  }

  /** Auditoria da Organização do utilizador e, quando é o Administrador da Plataforma, também a da plataforma. */
  private async recordForAdmin(actor: AuthContext, target: SecurityUser, entry: Omit<AuditEntry, 'organizationId'>): Promise<void> {
    await this.audit.record({ ...entry, organizationId: target.organizationId });
    if (actor.role === 'PLATFORM_ADMIN' && target.organizationId) await this.audit.record({ ...entry, organizationId: null });
  }
}
