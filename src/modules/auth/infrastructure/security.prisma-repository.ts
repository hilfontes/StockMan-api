import { Injectable } from '@nestjs/common';
import { Prisma, User as UserRecord, UserSession } from '@prisma/client';
import { PrismaService } from '@/shared/infrastructure/database/prisma.service';
import { DEFAULT_SECURITY_SETTINGS, SecuritySettings } from '../domain/security-policy';
import {
  ActiveSessionFilter,
  ActiveSessionRow,
  ISecurityRepository,
  LockedUserRow,
  ResetTokenRecord,
  SecurityUser,
  SecurityUserChanges,
  SessionEndReason,
  SessionRecord,
  SessionWithUser,
} from '../domain/security-repository.interface';

/** As definições são lidas em cada pedido autenticado: cache curta, invalidada ao gravar. */
const SETTINGS_CACHE_MS = 10_000;

type UserWithOrg = UserRecord & { organization: { name: string; requireTwoFactor: boolean } | null };

@Injectable()
export class SecurityPrismaRepository implements ISecurityRepository {
  private settingsCache: { value: SecuritySettings; at: number } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  // ── Definições ───────────────────────────────────────────────────────────────

  async getSettings(): Promise<SecuritySettings> {
    if (this.settingsCache && Date.now() - this.settingsCache.at < SETTINGS_CACHE_MS) return this.settingsCache.value;
    const row = await this.prisma.platformSettings.findUnique({ where: { id: 1 } });
    const value = row ? pickSettings(row) : { ...DEFAULT_SECURITY_SETTINGS };
    this.settingsCache = { value, at: Date.now() };
    return value;
  }

  async updateSettings(changes: Partial<SecuritySettings>, updatedById: string): Promise<SecuritySettings> {
    const row = await this.prisma.platformSettings.upsert({
      where: { id: 1 },
      create: { id: 1, ...DEFAULT_SECURITY_SETTINGS, ...changes, updatedById },
      update: { ...changes, updatedById },
    });
    this.settingsCache = null;
    return pickSettings(row);
  }

  // ── Utilizadores ─────────────────────────────────────────────────────────────

  async findUserById(id: string): Promise<SecurityUser | null> {
    const row = await this.prisma.user.findUnique({ where: { id }, include: { organization: { select: { name: true, requireTwoFactor: true } } } });
    return row ? toSecurityUser(row) : null;
  }

  async findUserByEmail(email: string): Promise<SecurityUser | null> {
    const row = await this.prisma.user.findUnique({ where: { email }, include: { organization: { select: { name: true, requireTwoFactor: true } } } });
    return row ? toSecurityUser(row) : null;
  }

  async updateUser(id: string, changes: SecurityUserChanges): Promise<void> {
    await this.prisma.user.update({ where: { id }, data: changes });
  }

  async listLockedUsers(filter: { organizationId?: string; businessUnitId?: string; roles?: UserRecord['role'][] }): Promise<LockedUserRow[]> {
    const rows = await this.prisma.user.findMany({
      where: {
        lockedAt: { not: null },
        ...(filter.organizationId ? { organizationId: filter.organizationId } : {}),
        ...(filter.businessUnitId ? { businessUnitId: filter.businessUnitId } : {}),
        ...(filter.roles ? { role: { in: filter.roles } } : {}),
      },
      orderBy: { lockedAt: 'desc' },
      take: 200,
      include: { organization: { select: { name: true } } },
    });
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      email: r.email,
      role: r.role,
      organizationId: r.organizationId,
      organizationName: r.organization?.name ?? null,
      businessUnitId: r.businessUnitId,
      lockedAt: r.lockedAt as Date,
      lockedReason: r.lockedReason,
    }));
  }

  // ── Sessões ──────────────────────────────────────────────────────────────────

  async createSession(session: Omit<SessionRecord, 'endedAt' | 'endReason' | 'lastActivityAt'>): Promise<void> {
    await this.prisma.userSession.create({ data: { ...session, lastActivityAt: session.createdAt } });
  }

  async findSession(id: string): Promise<SessionWithUser | null> {
    const row = await this.prisma.userSession.findUnique({
      where: { id },
      include: { user: { select: { email: true, extendedSessionTimeout: true } } },
    });
    if (!row) return null;
    return { ...toSession(row), userEmail: row.user.email, extendedSessionTimeout: row.user.extendedSessionTimeout };
  }

  async touchSession(id: string, at: Date): Promise<void> {
    await this.prisma.userSession.updateMany({ where: { id, endedAt: null }, data: { lastActivityAt: at } });
  }

  async endSession(id: string, reason: SessionEndReason, endedById?: string | null): Promise<boolean> {
    const result = await this.prisma.userSession.updateMany({
      where: { id, endedAt: null },
      data: { endedAt: new Date(), endReason: reason, endedById: endedById ?? null },
    });
    return result.count > 0;
  }

  async endUserSessions(
    userId: string,
    reason: SessionEndReason,
    options: { exceptId?: string; endedById?: string | null } = {},
  ): Promise<SessionRecord[]> {
    const where: Prisma.UserSessionWhereInput = {
      userId,
      endedAt: null,
      ...(options.exceptId ? { id: { not: options.exceptId } } : {}),
    };
    const open = await this.prisma.userSession.findMany({ where });
    if (open.length === 0) return [];
    const endedAt = new Date();
    await this.prisma.userSession.updateMany({
      where: { id: { in: open.map((s) => s.id) }, endedAt: null },
      data: { endedAt, endReason: reason, endedById: options.endedById ?? null },
    });
    // As sessões já expiradas também são fechadas, mas não contam como "terminadas" para o utilizador.
    return open.filter((s) => s.expiresAt > endedAt).map((s) => ({ ...toSession(s), endedAt, endReason: reason }));
  }

  async listUserSessions(userId: string, page: number, pageSize: number): Promise<{ items: SessionRecord[]; total: number }> {
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.userSession.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.userSession.count({ where: { userId } }),
    ]);
    return { items: rows.map(toSession), total };
  }

  async listActiveSessions(filter: ActiveSessionFilter): Promise<{ items: ActiveSessionRow[]; total: number }> {
    const userWhere: Prisma.UserWhereInput = {
      ...(filter.organizationId ? { organizationId: filter.organizationId } : {}),
      ...(filter.businessUnitId ? { businessUnitId: filter.businessUnitId } : {}),
      ...(filter.excludeRoles?.length ? { role: { notIn: filter.excludeRoles } } : {}),
      ...(filter.search
        ? { OR: [{ name: { contains: filter.search, mode: 'insensitive' } }, { email: { contains: filter.search, mode: 'insensitive' } }] }
        : {}),
    };
    const where: Prisma.UserSessionWhereInput = {
      endedAt: null,
      expiresAt: { gt: new Date() },
      ...(filter.userId ? { userId: filter.userId } : {}),
      user: userWhere,
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.userSession.findMany({
        where,
        orderBy: { lastActivityAt: 'desc' },
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
        include: {
          user: {
            select: {
              name: true,
              email: true,
              role: true,
              extendedSessionTimeout: true,
              organization: { select: { name: true } },
              businessUnit: { select: { name: true } },
            },
          },
        },
      }),
      this.prisma.userSession.count({ where }),
    ]);
    return {
      total,
      items: rows.map((r) => ({
        ...toSession(r),
        userName: r.user.name,
        userEmail: r.user.email,
        role: r.user.role,
        extendedSessionTimeout: r.user.extendedSessionTimeout,
        organizationName: r.user.organization?.name ?? null,
        businessUnitName: r.user.businessUnit?.name ?? null,
      })),
    };
  }

  async findStaleSessions(now: Date, limit: number): Promise<SessionWithUser[]> {
    const settings = await this.getSettings();
    // Candidatas: inativas há mais do que o menor limite possível, ou expiradas (a regra fina é aplicada no serviço).
    const minIdle = Math.min(settings.sessionIdleMinutes, settings.sessionIdleMinutesExtended) + settings.sessionWarningMinutes;
    const rows = await this.prisma.userSession.findMany({
      where: {
        endedAt: null,
        OR: [{ expiresAt: { lte: now } }, { lastActivityAt: { lt: new Date(now.getTime() - minIdle * 60_000) } }],
      },
      take: limit,
      orderBy: { lastActivityAt: 'asc' },
      include: { user: { select: { email: true, extendedSessionTimeout: true } } },
    });
    return rows.map((r) => ({ ...toSession(r), userEmail: r.user.email, extendedSessionTimeout: r.user.extendedSessionTimeout }));
  }

  // ── Tokens de redefinição ────────────────────────────────────────────────────

  async createResetToken(token: { userId: string; tokenHash: string; expiresAt: Date; ip: string | null }): Promise<void> {
    await this.prisma.passwordResetToken.create({ data: token });
  }

  countResetTokensSince(userId: string, since: Date): Promise<number> {
    return this.prisma.passwordResetToken.count({ where: { userId, createdAt: { gte: since } } });
  }

  async findResetToken(tokenHash: string): Promise<ResetTokenRecord | null> {
    const row = await this.prisma.passwordResetToken.findUnique({ where: { tokenHash } });
    return row ? { id: row.id, userId: row.userId, expiresAt: row.expiresAt, usedAt: row.usedAt } : null;
  }

  async consumeResetToken(id: string, at: Date): Promise<boolean> {
    const result = await this.prisma.passwordResetToken.updateMany({ where: { id, usedAt: null }, data: { usedAt: at } });
    return result.count > 0;
  }
}

function pickSettings(row: SecuritySettings): SecuritySettings {
  return {
    sessionIdleMinutes: row.sessionIdleMinutes,
    sessionIdleMinutesExtended: row.sessionIdleMinutesExtended,
    sessionWarningMinutes: row.sessionWarningMinutes,
    singleSessionPerUser: row.singleSessionPerUser,
    maxFailedLogins: row.maxFailedLogins,
    failedLoginResetMinutes: row.failedLoginResetMinutes,
    requireTwoFactorPlatformAdmins: row.requireTwoFactorPlatformAdmins,
  };
}

function toSession(row: UserSession): SessionRecord {
  return {
    id: row.id,
    userId: row.userId,
    organizationId: row.organizationId,
    createdAt: row.createdAt,
    lastActivityAt: row.lastActivityAt,
    expiresAt: row.expiresAt,
    endedAt: row.endedAt,
    endReason: row.endReason,
    ip: row.ip,
    userAgent: row.userAgent,
    twoFactorMethod: row.twoFactorMethod,
  };
}

function toSecurityUser(row: UserWithOrg): SecurityUser {
  return {
    id: row.id,
    organizationId: row.organizationId,
    organizationName: row.organization?.name ?? null,
    organizationRequiresTwoFactor: row.organization?.requireTwoFactor ?? false,
    businessUnitId: row.businessUnitId,
    name: row.name,
    email: row.email,
    role: row.role,
    status: row.status,
    passwordHash: row.passwordHash,
    passwordChangedAt: row.passwordChangedAt,
    failedLoginCount: row.failedLoginCount,
    lastFailedLoginAt: row.lastFailedLoginAt,
    lockedAt: row.lockedAt,
    lockedReason: row.lockedReason,
    twoFactorEnabled: row.twoFactorEnabled,
    twoFactorSecret: row.twoFactorSecret,
    twoFactorPendingSecret: row.twoFactorPendingSecret,
    twoFactorEnabledAt: row.twoFactorEnabledAt,
    twoFactorFailedCount: row.twoFactorFailedCount,
    twoFactorLockedUntil: row.twoFactorLockedUntil,
    twoFactorRecoveryCodes: row.twoFactorRecoveryCodes,
    extendedSessionTimeout: row.extendedSessionTimeout,
  };
}
