import { Injectable } from '@nestjs/common';
import { Organization as OrgRecord, Prisma } from '@prisma/client';
import { RecordStatus } from '@/shared/domain/auth-context';
import { PrismaService } from '@/shared/infrastructure/database/prisma.service';
import { uniqueViolationFields } from '@/shared/infrastructure/database/prisma-errors';
import { User } from '@/modules/users/domain/user.entity';
import { EmailAlreadyInUseError } from '@/modules/users/domain/user.errors';
import { Organization } from '../domain/organization.entity';
import { OrganizationDuplicateError } from '../domain/organization.errors';
import { IOrganizationRepository, OrganizationListRow } from '../domain/organization-repository.interface';

export const DEFAULT_UNITS_OF_MEASURE = [
  { code: 'UN', name: 'Unidade' },
  { code: 'KG', name: 'Quilograma' },
  { code: 'L', name: 'Litro' },
  { code: 'CX', name: 'Caixa' },
  { code: 'PCT', name: 'Pacote' },
  { code: 'M', name: 'Metro' },
];

@Injectable()
export class OrganizationPrismaRepository implements IOrganizationRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<Organization | null> {
    const row = await this.prisma.organization.findUnique({ where: { id } });
    return row ? toDomain(row) : null;
  }

  async list(filter: { search?: string; status?: RecordStatus; page: number; pageSize: number }): Promise<{ items: OrganizationListRow[]; total: number }> {
    const where: Prisma.OrganizationWhereInput = {
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.search
        ? { OR: [{ name: { contains: filter.search, mode: 'insensitive' } }, { code: { contains: filter.search, mode: 'insensitive' } }] }
        : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.organization.findMany({
        where,
        orderBy: { name: 'asc' },
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
        include: {
          _count: { select: { businessUnits: true, stockPoints: true, users: true } },
          users: { where: { role: 'SUPER_ADMIN' }, select: { id: true, name: true, email: true, status: true, lockedAt: true } },
        },
      }),
      this.prisma.organization.count({ where }),
    ]);
    return {
      total,
      items: rows.map((r) => ({
        id: r.id,
        code: r.code,
        name: r.name,
        nif: r.nif,
        status: r.status,
        requireTwoFactor: r.requireTwoFactor,
        createdAt: r.createdAt,
        businessUnitCount: r._count.businessUnits,
        stockPointCount: r._count.stockPoints,
        userCount: r._count.users,
        superAdmins: r.users,
      })),
    };
  }

  async save(organization: Organization): Promise<void> {
    const { id, createdAt: _c, updatedAt: _u, ...data } = organization.snapshot();
    try {
      await this.prisma.organization.upsert({ where: { id }, create: { id, ...data }, update: data });
    } catch (error: unknown) {
      throw translate(error, organization);
    }
  }

  async createWithFounder(organization: Organization, founder: User, seedDefaults: boolean): Promise<void> {
    const { id, createdAt: _c, updatedAt: _u, ...data } = organization.snapshot();
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.organization.create({ data: { id, ...data } });
        await tx.user.create({
          data: {
            id: founder.id,
            organizationId: id,
            businessUnitId: null,
            name: founder.name,
            email: founder.email,
            phone: founder.phone,
            role: founder.role,
            status: founder.status,
            allStockPoints: true,
            permissions: founder.permissions,
            locale: founder.locale,
            theme: founder.theme,
            activationTokenHash: founder.activationTokenHash,
            activationTokenExpires: founder.activationTokenExpires,
          },
        });
        if (seedDefaults) {
          await tx.unitOfMeasure.createMany({
            data: DEFAULT_UNITS_OF_MEASURE.map((u) => ({ ...u, organizationId: id })),
          });
        }
      });
    } catch (error: unknown) {
      const fields = uniqueViolationFields(error);
      if (fields?.includes('email')) throw new EmailAlreadyInUseError(founder.email);
      throw translate(error, organization);
    }
  }
}

function translate(error: unknown, org: Organization): unknown {
  const fields = uniqueViolationFields(error);
  if (!fields) return error;
  if (fields.includes('code')) return new OrganizationDuplicateError('code', org.code);
  if (fields.includes('nif')) return new OrganizationDuplicateError('nif', org.snapshot().nif ?? '');
  return new OrganizationDuplicateError('name', org.name);
}

function toDomain(row: OrgRecord): Organization {
  return Organization.restore({
    id: row.id,
    code: row.code,
    name: row.name,
    nif: row.nif,
    address: row.address,
    country: row.country,
    phone: row.phone,
    email: row.email,
    currency: row.currency,
    locale: row.locale,
    status: row.status,
    requireTwoFactor: row.requireTwoFactor,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}
