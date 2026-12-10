import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { AccessDeniedError } from '@/shared/domain/errors/domain.error';
import {
  IStockPointScope,
  StockPointScopeFilter,
} from '@/shared/application/ports/stock-point-scope.port';
import { PrismaService } from '../database/prisma.service';

/** UUID nulo: garante zero resultados quando o utilizador não tem UN. */
const NO_MATCH_ID = '00000000-0000-0000-0000-000000000000';

@Injectable()
export class PrismaStockPointScopeAdapter implements IStockPointScope {
  constructor(private readonly prisma: PrismaService) {}

  async resolve(actor: AuthContext, filter: StockPointScopeFilter = {}): Promise<string[]> {
    const organizationId = AccessPolicy.organizationOf(actor);

    if (filter.businessUnitId && !AccessPolicy.canAccessBusinessUnit(actor, filter.businessUnitId)) {
      throw new AccessDeniedError('Não tem acesso a esta Unidade de Negócio');
    }

    const where: Prisma.StockPointWhereInput = { organizationId, status: 'ACTIVE' };
    if (!AccessPolicy.seesAllBusinessUnits(actor)) {
      where.businessUnitId = actor.businessUnitId ?? NO_MATCH_ID;
      if (!actor.allStockPoints) where.id = { in: actor.stockPointIds };
    }
    if (filter.businessUnitId) where.businessUnitId = filter.businessUnitId;

    const points = await this.prisma.stockPoint.findMany({ where, select: { id: true } });
    const ids = points.map((p) => p.id);

    if (filter.stockPointId) {
      if (!ids.includes(filter.stockPointId)) {
        throw new AccessDeniedError('Não tem acesso a este Ponto de Stock');
      }
      return [filter.stockPointId];
    }
    return ids;
  }
}
