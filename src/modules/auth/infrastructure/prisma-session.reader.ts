import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext, Permission } from '@/shared/domain/auth-context';
import { PrismaService } from '@/shared/infrastructure/database/prisma.service';
import { ISessionReader, SessionContext } from '../application/ports/session.ports';
import { idleMinutesFor } from '../domain/security-policy';
import { ISecurityRepository, SECURITY_REPOSITORY } from '../domain/security-repository.interface';

@Injectable()
export class PrismaSessionReader implements ISessionReader {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(SECURITY_REPOSITORY) private readonly security: ISecurityRepository,
  ) {}

  async loadAuthContext(userId: string): Promise<AuthContext | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        stockPoints: { select: { stockPointId: true } },
        organization: { select: { status: true } },
        businessUnit: { select: { status: true } },
      },
    });
    if (!user || user.status !== 'ACTIVE') return null;
    if (user.organizationId && user.organization?.status !== 'ACTIVE') return null;
    // UC-S01 A2 — UN desativada bloqueia o login dos seus utilizadores
    if (user.businessUnitId && user.businessUnit?.status !== 'ACTIVE') return null;
    return {
      userId: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      organizationId: user.organizationId,
      businessUnitId: user.businessUnitId,
      permissions: user.permissions as Permission[],
      allStockPoints: user.allStockPoints,
      stockPointIds: user.stockPoints.map((s) => s.stockPointId),
    };
  }

  async isOrganizationActive(organizationId: string): Promise<boolean> {
    const org = await this.prisma.organization.findUnique({ where: { id: organizationId }, select: { status: true } });
    return org?.status === 'ACTIVE';
  }

  async loadSessionContext(actor: AuthContext): Promise<SessionContext> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: actor.userId },
      select: { locale: true, theme: true, extendedSessionTimeout: true },
    });
    const settings = await this.security.getSettings();
    const base: SessionContext = {
      user: {
        id: actor.userId,
        name: actor.name,
        email: actor.email,
        role: actor.role,
        permissions: actor.permissions,
        locale: user.locale,
        theme: user.theme,
      },
      organization: null,
      businessUnits: [],
      security: {
        sessionId: actor.sessionId ?? null,
        idleMinutes: idleMinutesFor(settings, user.extendedSessionTimeout),
        warningMinutes: settings.sessionWarningMinutes,
      },
    };
    if (!actor.organizationId) return base;

    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: actor.organizationId } });
    base.organization = { id: org.id, code: org.code, name: org.name, hasLogo: !!org.logoPath, currency: org.currency };

    const buWhere: Prisma.BusinessUnitWhereInput = { organizationId: org.id, status: 'ACTIVE' };
    if (!AccessPolicy.seesAllBusinessUnits(actor)) buWhere.id = actor.businessUnitId ?? '__none__';
    const pointWhere: Prisma.StockPointWhereInput = { status: 'ACTIVE' };
    if (!AccessPolicy.seesAllBusinessUnits(actor) && !actor.allStockPoints) {
      pointWhere.id = { in: actor.stockPointIds };
    }

    const units = await this.prisma.businessUnit.findMany({
      where: buWhere,
      orderBy: { name: 'asc' },
      include: {
        stockPoints: {
          where: pointWhere,
          orderBy: { name: 'asc' },
          select: { id: true, code: true, name: true, type: true },
        },
      },
    });
    base.businessUnits = units.map((u) => ({ id: u.id, code: u.code, name: u.name, stockPoints: u.stockPoints }));
    return base;
  }
}
