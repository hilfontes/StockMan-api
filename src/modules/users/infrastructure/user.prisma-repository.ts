import { Injectable } from '@nestjs/common';
import { Prisma, User as UserRecord } from '@prisma/client';
import { Permission } from '@/shared/domain/auth-context';
import { PrismaService } from '@/shared/infrastructure/database/prisma.service';
import { uniqueViolationFields } from '@/shared/infrastructure/database/prisma-errors';
import { ThemePreference, User } from '../domain/user.entity';
import { EmailAlreadyInUseError } from '../domain/user.errors';
import { IUserRepository, UserListFilter, UserListRow } from '../domain/user-repository.interface';

type UserWithPoints = UserRecord & { stockPoints: { stockPointId: string }[] };

@Injectable()
export class UserPrismaRepository implements IUserRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<User | null> {
    const row = await this.prisma.user.findUnique({ where: { id }, include: { stockPoints: true } });
    return row ? toDomain(row) : null;
  }

  async findByEmail(email: string): Promise<User | null> {
    const row = await this.prisma.user.findUnique({ where: { email }, include: { stockPoints: true } });
    return row ? toDomain(row) : null;
  }

  async findByActivationTokenHash(hash: string): Promise<User | null> {
    const row = await this.prisma.user.findFirst({
      where: { activationTokenHash: hash },
      include: { stockPoints: true },
    });
    return row ? toDomain(row) : null;
  }

  async emailExists(email: string): Promise<boolean> {
    return (await this.prisma.user.count({ where: { email } })) > 0;
  }

  countActiveSuperAdmins(organizationId: string): Promise<number> {
    return this.prisma.user.count({ where: { organizationId, role: 'SUPER_ADMIN', status: 'ACTIVE' } });
  }

  async list(filter: UserListFilter): Promise<{ items: UserListRow[]; total: number }> {
    const where: Prisma.UserWhereInput = {
      organizationId: filter.organizationId,
      ...(filter.businessUnitId ? { businessUnitId: filter.businessUnitId } : {}),
      ...(filter.role ? { role: filter.role } : {}),
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.search
        ? {
            OR: [
              { name: { contains: filter.search, mode: 'insensitive' } },
              { email: { contains: filter.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        orderBy: { name: 'asc' },
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
        include: { businessUnit: { select: { name: true } }, _count: { select: { stockPoints: true } } },
      }),
      this.prisma.user.count({ where }),
    ]);
    return {
      total,
      items: rows.map((r) => ({
        id: r.id,
        name: r.name,
        email: r.email,
        role: r.role,
        status: r.status,
        businessUnitId: r.businessUnitId,
        businessUnitName: r.businessUnit?.name ?? null,
        allStockPoints: r.allStockPoints,
        stockPointCount: r._count.stockPoints,
        lastLoginAt: r.lastLoginAt,
        locked: !!r.lockedAt,
        twoFactorEnabled: r.twoFactorEnabled,
      })),
    };
  }

  /** Termina as sessões ativas (ex.: utilizador desativado — UC-A03). */
  async endActiveSessions(userId: string, endedById: string): Promise<number> {
    const result = await this.prisma.userSession.updateMany({
      where: { userId, endedAt: null },
      data: { endedAt: new Date(), endReason: 'ACCOUNT_DISABLED', endedById },
    });
    return result.count;
  }

  async save(user: User): Promise<void> {
    const data = {
      organizationId: user.organizationId,
      businessUnitId: user.businessUnitId,
      name: user.name,
      email: user.email,
      phone: user.phone,
      passwordHash: user.passwordHash,
      role: user.role,
      status: user.status,
      allStockPoints: user.allStockPoints,
      permissions: user.permissions,
      locale: user.locale,
      theme: user.theme,
      activationTokenHash: user.activationTokenHash,
      activationTokenExpires: user.activationTokenExpires,
      lastLoginAt: user.lastLoginAt,
      extendedSessionTimeout: user.extendedSessionTimeout,
    };
    try {
      await this.prisma.$transaction([
        this.prisma.user.upsert({
          where: { id: user.id },
          create: { id: user.id, ...data },
          update: data,
        }),
        this.prisma.userStockPoint.deleteMany({ where: { userId: user.id } }),
        this.prisma.userStockPoint.createMany({
          data: user.stockPointIds.map((stockPointId) => ({ userId: user.id, stockPointId })),
        }),
      ]);
    } catch (error: unknown) {
      if (uniqueViolationFields(error)) throw new EmailAlreadyInUseError(user.email);
      throw error;
    }
  }
}

export function toDomain(row: UserWithPoints): User {
  return User.restore({
    id: row.id,
    organizationId: row.organizationId,
    businessUnitId: row.businessUnitId,
    name: row.name,
    email: row.email,
    phone: row.phone,
    passwordHash: row.passwordHash,
    role: row.role,
    status: row.status,
    allStockPoints: row.allStockPoints,
    stockPointIds: row.stockPoints.map((s) => s.stockPointId),
    permissions: row.permissions as Permission[],
    locale: row.locale,
    theme: row.theme as ThemePreference,
    activationTokenHash: row.activationTokenHash,
    activationTokenExpires: row.activationTokenExpires,
    lastLoginAt: row.lastLoginAt,
    extendedSessionTimeout: row.extendedSessionTimeout,
    lockedAt: row.lockedAt,
    lockedReason: row.lockedReason,
    twoFactorEnabled: row.twoFactorEnabled,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}
