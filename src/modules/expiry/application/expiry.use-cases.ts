import { Inject, Injectable } from '@nestjs/common';
import { Paginated, paginate } from '@/shared/application/dtos/pagination.dto';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { IStockPointScope, STOCK_POINT_SCOPE } from '@/shared/application/ports/stock-point-scope.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { AccessDeniedError, EntityNotFoundError } from '@/shared/domain/errors/domain.error';
import { LotExpiryState, canManageLots, classifyExpiry, expiryWindow } from '../domain/expiry-policy';
import { EXPIRY_REPOSITORY, ExpiryKpis, ExpiryLotRow, IExpiryRepository } from '../domain/expiry-repository.interface';
import { ListExpiryLotsQueryDto } from './expiry.dtos';

export interface ExpiryLotsResult extends Paginated<ExpiryLotRow & { state: LotExpiryState }> {
  kpis: ExpiryKpis;
  /** Pode marcar promoção e abater/transferir (gestores). */
  canManage: boolean;
}

/** UC-S11 — Validades: lotes expirados e a expirar nos pontos acessíveis. */
@Injectable()
export class ExpiryUseCases {
  constructor(
    @Inject(EXPIRY_REPOSITORY) private readonly repo: IExpiryRepository,
    @Inject(STOCK_POINT_SCOPE) private readonly scope: IStockPointScope,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
  ) {}

  /** UC-S11 Validades 2–3 — lista (ordenada pela validade mais próxima) e indicadores. */
  async list(actor: AuthContext, q: ListExpiryLotsQueryDto): Promise<ExpiryLotsResult> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const contextIds = await this.scope.resolve(actor, { businessUnitId: q.businessUnitId, stockPointId: q.stockPointId });
    const scopeIds = q.pointId ? contextIds.filter((id) => id === q.pointId) : contextIds;
    const [list, kpis] = await Promise.all([
      this.repo.list({
        organizationId,
        scopeIds,
        window: expiryWindow(q.status ?? 'ALL', q.days),
        search: q.search?.trim() || undefined,
        categoryId: q.categoryId,
        onPromotion: q.onPromotion,
        sort: q.sort ?? 'expiry',
        order: q.order ?? 'asc',
        page: q.page,
        pageSize: q.pageSize,
      }),
      this.repo.kpis(organizationId, contextIds),
    ]);
    const items = list.items.map((r) => ({ ...r, state: classifyExpiry(r.daysToExpire, r.product.expiryAlertDays) }));
    return { ...paginate(items, list.total, q), kpis, canManage: canManageLots(actor) };
  }

  /** UC-S11 Validades 4 — "Marcar como em promoção/remarcação" (informativo, auditado). */
  async setPromotion(actor: AuthContext, id: string, onPromotion: boolean): Promise<{ id: string; onPromotion: boolean }> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const accessible = new Set(await this.scope.resolve(actor));
    const lot = await this.repo.findLot(organizationId, id);
    if (!lot || !accessible.has(lot.stockPointId)) throw new EntityNotFoundError('Lote', id);
    if (!canManageLots(actor)) throw new AccessDeniedError('Só o Gestor de Stock ou o Administrador podem marcar lotes em promoção');
    if (lot.onPromotion !== onPromotion) {
      await this.repo.setPromotion(organizationId, id, onPromotion);
      await this.audit.record({
        organizationId,
        userId: actor.userId,
        action: 'STOCK_LOT_PROMOTION_UPDATED',
        entityType: 'StockLot',
        entityId: id,
        before: { onPromotion: lot.onPromotion },
        after: { onPromotion, lotNumber: lot.lotNumber, productId: lot.productId, stockPointId: lot.stockPointId },
      });
    }
    return { id, onPromotion };
  }
}
