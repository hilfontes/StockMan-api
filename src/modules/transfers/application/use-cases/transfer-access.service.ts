import { Inject, Injectable } from '@nestjs/common';
import { IStockPointScope, STOCK_POINT_SCOPE } from '@/shared/application/ports/stock-point-scope.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { AccessDeniedError, EntityNotFoundError } from '@/shared/domain/errors/domain.error';
import { ITransferRepository, TRANSFER_REPOSITORY, TransferHeader } from '../../domain/transfer-repository.interface';
import { TransferViewer } from '../../domain/transfer-policy';

/** Resolve o âmbito do utilizador e carrega remessas visíveis (origem ou destino acessível — UC-T01). */
@Injectable()
export class TransferAccessService {
  constructor(
    @Inject(TRANSFER_REPOSITORY) private readonly transfers: ITransferRepository,
    @Inject(STOCK_POINT_SCOPE) private readonly scope: IStockPointScope,
  ) {}

  async viewer(actor: AuthContext): Promise<TransferViewer & { organizationId: string }> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const ids = await this.scope.resolve(actor);
    return { actor, accessiblePointIds: new Set(ids), organizationId };
  }

  async load(actor: AuthContext, id: string): Promise<{ viewer: TransferViewer & { organizationId: string }; header: TransferHeader }> {
    const viewer = await this.viewer(actor);
    const header = await this.transfers.findHeader(viewer.organizationId, id);
    if (!header || !this.canSee(viewer, header)) throw new EntityNotFoundError('Remessa', id);
    return { viewer, header };
  }

  canSee(viewer: TransferViewer, h: { originStockPointId: string; destinationStockPointId: string }): boolean {
    return viewer.accessiblePointIds.has(h.originStockPointId) || viewer.accessiblePointIds.has(h.destinationStockPointId);
  }

  /** Árbitro de divergências contestadas (UC-T06 A1): Admin da UN; Super Admin se forem UN diferentes. */
  assertArbiter(actor: AuthContext, h: TransferHeader): void {
    const sameUnit = h.originBusinessUnitId === h.destinationBusinessUnitId;
    const ok =
      actor.role === 'SUPER_ADMIN' ||
      (sameUnit && actor.role === 'BU_ADMIN' && actor.businessUnitId === h.originBusinessUnitId);
    if (!ok) {
      throw new AccessDeniedError(
        sameUnit
          ? 'Divergência em arbitragem: decisão reservada ao Administrador da UN'
          : 'Divergência em arbitragem entre UN: decisão reservada ao Super Admin de UN',
      );
    }
  }
}
