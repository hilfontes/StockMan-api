import { Inject, Injectable } from '@nestjs/common';
import { Paginated, paginate } from '@/shared/application/dtos/pagination.dto';
import { IStockPointScope, STOCK_POINT_SCOPE } from '@/shared/application/ports/stock-point-scope.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { canSeeStockOfPoint } from '@/shared/domain/stock-visibility';
import { AlertKpis, AlertRow, IReplenishmentRepository, REPLENISHMENT_REPOSITORY } from '../domain/replenishment-repository.interface';
import { SuggestedOrigin, chooseSuggestedOrigin, suggestedQuantity } from '../domain/replenishment-rules';
import { ListAlertsQueryDto } from './replenishment.dtos';

export type AlertItem = Omit<AlertRow, 'product'> & {
  product: Omit<AlertRow['product'], 'packagingFactors'> & { packagingFactor: number | null };
  suggestedQty: number;
  /** `accessible` = o utilizador pode criar uma remessa a partir deste ponto (acesso à origem). */
  /** O excedente vai a null quando o utilizador não pode ver o stock do ponto de origem. */
  suggestedOrigin: Omit<SuggestedOrigin, 'surplus'> & { surplus: number | null; accessible: boolean };
};

export interface AlertListResult extends Paginated<AlertItem> {
  kpis: AlertKpis;
}

/** UC-S11 — Reposição: alertas abertos com quantidade e origem sugeridas (passos 3 a 5). */
@Injectable()
export class ListReplenishmentAlertsUseCase {
  constructor(
    @Inject(REPLENISHMENT_REPOSITORY) private readonly repo: IReplenishmentRepository,
    @Inject(STOCK_POINT_SCOPE) private readonly scope: IStockPointScope,
  ) {}

  async execute(actor: AuthContext, q: ListAlertsQueryDto): Promise<AlertListResult> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const scopeIds = await this.scope.resolve(actor, { businessUnitId: q.businessUnitId, stockPointId: q.stockPointId });
    const accessible = new Set(await this.scope.resolve(actor));

    // Reflete alterações de mínimos sem movimento e a ligação aos documentos (passo 7).
    await this.repo.sync(organizationId);

    const [list, kpis] = await Promise.all([
      this.repo.list({
        organizationId,
        scopeIds,
        status: q.status,
        level: q.level,
        categoryId: q.categoryId,
        search: q.search?.trim() || undefined,
        page: q.page,
        pageSize: q.pageSize,
      }),
      this.repo.kpis(organizationId, scopeIds),
    ]);
    const candidates = await this.repo.originCandidates(organizationId, [...new Set(list.items.map((r) => r.product.id))]);

    const items = list.items.map((r): AlertItem => {
      const { packagingFactors, ...product } = r.product;
      const factors = packagingFactors.filter((f) => f > 1);
      const origin = chooseSuggestedOrigin({
        alertPoint: { stockPointId: r.stockPoint.id, businessUnitId: r.stockPoint.businessUnitId },
        candidates: candidates.get(r.product.id) ?? [],
        preferredSupplier: r.product.preferredSupplier,
      });
      const originAccessible = origin.kind === 'POINT' && accessible.has(origin.id);
      const originPoint = candidates.get(r.product.id)?.find((c) => c.stockPointId === origin.id);
      return {
        ...r,
        product: { ...product, packagingFactor: factors.length ? Math.min(...factors) : null },
        daysLeft: r.daysLeft === null ? null : Math.round(r.daysLeft * 10) / 10,
        suggestedQty: suggestedQuantity({
          quantity: r.quantity,
          incoming: r.incoming,
          minStock: r.minStock,
          maxStock: r.maxStock,
          packagingFactors,
        }),
        suggestedOrigin: {
          ...origin,
          surplus: canSeeStockOfPoint(actor, originAccessible, originPoint) ? origin.surplus : null,
          accessible: originAccessible,
        },
      };
    });
    return { ...paginate(items, list.total, q), kpis };
  }
}
