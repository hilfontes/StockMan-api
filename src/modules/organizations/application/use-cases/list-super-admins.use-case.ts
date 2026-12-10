import { Injectable } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsUUID } from 'class-validator';
import { Prisma } from '@prisma/client';
import { Paginated, paginate, PaginationQueryDto } from '@/shared/application/dtos/pagination.dto';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { PrismaService } from '@/shared/infrastructure/database/prisma.service';

const emptyToUndefined = ({ value }: { value: unknown }) => (value === '' || value === null ? undefined : value);

export class ListSuperAdminsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsUUID() organizationId?: string;
  @ApiPropertyOptional({ enum: ['PENDING_ACTIVATION', 'ACTIVE', 'INACTIVE', 'LOCKED'] })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsIn(['PENDING_ACTIVATION', 'ACTIVE', 'INACTIVE', 'LOCKED'])
  accountStatus?: 'PENDING_ACTIVATION' | 'ACTIVE' | 'INACTIVE' | 'LOCKED';
}

export interface SuperAdminRow {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  status: string;
  locked: boolean;
  lockedAt: Date | null;
  lockedReason: string | null;
  twoFactorEnabled: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
  organization: { id: string; code: string; name: string; status: string; requireTwoFactor: boolean };
}

/**
 * UC-S15 — Super Admins de UN de todas as Organizações (Plataforma › Super Admins de UN).
 * Só dados de conta (estado, último acesso, 2FA, bloqueio); nunca dados operacionais.
 */
@Injectable()
export class ListSuperAdminsUseCase {
  constructor(private readonly prisma: PrismaService) {}

  async execute(actor: AuthContext, query: ListSuperAdminsQueryDto): Promise<Paginated<SuperAdminRow>> {
    AccessPolicy.assertPlatformAdmin(actor);
    const search = query.search?.trim();
    const where: Prisma.UserWhereInput = {
      role: 'SUPER_ADMIN',
      organizationId: query.organizationId ?? { not: null },
      ...(query.accountStatus === 'LOCKED' ? { lockedAt: { not: null } } : query.accountStatus ? { status: query.accountStatus } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { email: { contains: search, mode: 'insensitive' } },
              { organization: { name: { contains: search, mode: 'insensitive' } } },
              { organization: { code: { contains: search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        orderBy: [{ organization: { name: 'asc' } }, { name: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          status: true,
          lockedAt: true,
          lockedReason: true,
          twoFactorEnabled: true,
          lastLoginAt: true,
          createdAt: true,
          organization: { select: { id: true, code: true, name: true, status: true, requireTwoFactor: true } },
        },
      }),
      this.prisma.user.count({ where }),
    ]);
    const items = rows
      .filter((r) => r.organization)
      .map(({ organization, ...r }) => ({ ...r, locked: r.lockedAt !== null, organization: organization! }));
    return paginate(items, total, query);
  }
}
