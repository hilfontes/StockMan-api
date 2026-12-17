import { Inject, Injectable } from '@nestjs/common';
import { IStockPointScope, STOCK_POINT_SCOPE } from '@/shared/application/ports/stock-point-scope.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { EntityNotFoundError } from '@/shared/domain/errors/domain.error';
import { RequisitionViewer, canSee } from '../domain/requisition-policy';
import { IRequisitionRepository, REQUISITION_REPOSITORY, RequisitionState, StockSnapshot } from '../domain/requisition-repository.interface';

export type Viewer = RequisitionViewer & { organizationId: string };

/** Disponibilidade no ponto fornecedor (2.2): detalhada conforme canSeeSupplyingStock. */
export type SupplyingAvailability =
  | { detailed: true; quantity: number; reserved: number; available: number; inStock: boolean }
  | { detailed: false; quantity: null; reserved: null; available: null; inStock: boolean };

export function availabilityOf(snapshot: StockSnapshot | undefined, detailed: boolean): SupplyingAvailability {
  const quantity = snapshot?.quantity ?? 0;
  const reserved = snapshot?.reserved ?? 0;
  const available = Math.max(Math.round((quantity - reserved) * 1000) / 1000, 0);
  return detailed
    ? { detailed: true, quantity, reserved, available, inStock: available > 0 }
    : { detailed: false, quantity: null, reserved: null, available: null, inStock: available > 0 };
}

/** Resolve o âmbito do utilizador e carrega requisições visíveis (lado requisitante ou fornecedor). */
@Injectable()
export class RequisitionAccessService {
  constructor(
    @Inject(REQUISITION_REPOSITORY) private readonly repo: IRequisitionRepository,
    @Inject(STOCK_POINT_SCOPE) private readonly scope: IStockPointScope,
  ) {}

  async viewer(actor: AuthContext): Promise<Viewer> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const ids = await this.scope.resolve(actor);
    return { actor, accessiblePointIds: new Set(ids), organizationId };
  }

  async load(actor: AuthContext, id: string): Promise<{ viewer: Viewer; state: RequisitionState }> {
    const viewer = await this.viewer(actor);
    const state = await this.repo.findState(viewer.organizationId, id);
    if (!state || !canSee(viewer, state)) throw new EntityNotFoundError('Requisição', id);
    return { viewer, state };
  }
}
