import { Injectable } from '@nestjs/common';
import { DuplicateValueError } from '@/shared/domain/errors/domain.error';
import { PrismaService } from '@/shared/infrastructure/database/prisma.service';
import { uniqueViolationFields } from '@/shared/infrastructure/database/prisma-errors';
import { IUnitOfMeasureRepository, UnitOfMeasureRow } from '../domain/catalog-repository.interfaces';

const select = { id: true, code: true, name: true, status: true } as const;

@Injectable()
export class UnitOfMeasurePrismaRepository implements IUnitOfMeasureRepository {
  constructor(private readonly prisma: PrismaService) {}

  list(organizationId: string): Promise<UnitOfMeasureRow[]> {
    return this.prisma.unitOfMeasure.findMany({ where: { organizationId }, orderBy: { code: 'asc' }, select });
  }

  findById(organizationId: string, id: string): Promise<UnitOfMeasureRow | null> {
    return this.prisma.unitOfMeasure.findFirst({ where: { organizationId, id }, select });
  }

  async create(organizationId: string, code: string, name: string): Promise<UnitOfMeasureRow> {
    try {
      return await this.prisma.unitOfMeasure.create({ data: { organizationId, code, name }, select });
    } catch (error: unknown) {
      if (uniqueViolationFields(error)) throw new DuplicateValueError('UnitOfMeasure', 'code', code);
      throw error;
    }
  }
}
