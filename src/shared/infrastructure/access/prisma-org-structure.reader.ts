import { Injectable } from '@nestjs/common';
import {
  BusinessUnitRef,
  IOrgStructureReader,
  StockPointRef,
} from '@/shared/application/ports/org-structure.port';
import { PrismaService } from '../database/prisma.service';

@Injectable()
export class PrismaOrgStructureReader implements IOrgStructureReader {
  constructor(private readonly prisma: PrismaService) {}

  findBusinessUnit(organizationId: string, id: string): Promise<BusinessUnitRef | null> {
    return this.prisma.businessUnit.findFirst({
      where: { id, organizationId },
      select: { id: true, organizationId: true, name: true, status: true },
    });
  }

  findStockPoints(organizationId: string, ids: string[]): Promise<StockPointRef[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return this.prisma.stockPoint.findMany({
      where: { organizationId, id: { in: ids } },
      select: { id: true, organizationId: true, businessUnitId: true, name: true, status: true },
    });
  }
}
