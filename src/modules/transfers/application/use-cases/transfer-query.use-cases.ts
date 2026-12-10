import { Inject, Injectable } from '@nestjs/common';
import { Paginated, paginate } from '@/shared/application/dtos/pagination.dto';
import { IStockPointScope, STOCK_POINT_SCOPE } from '@/shared/application/ports/stock-point-scope.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { AccessDeniedError, EntityNotFoundError } from '@/shared/domain/errors/domain.error';
import {
  ITransferRepository,
  KpiCondition,
  PointInfo,
  PointRef,
  ProductCandidate,
  StockSnapshot,
  TRANSFER_REPOSITORY,
  TransferDetailData,
  TransferListFilter,
  UserRef,
} from '../../domain/transfer-repository.interface';
import {
  RESERVED_STATUSES,
  TRANSFER_TABS,
  TransferAction,
  TransferStatus,
  TransferTab,
  TransferType,
  availableActions,
  isOverdue,
  primaryAction,
} from '../../domain/transfer-policy';
import { LotAllocation, RESOLUTIONS_BY_TYPE, allocateFefo, isExpired } from '../../domain/transfer-stock-rules';
import { ListTransfersQueryDto, TransferProductsQueryDto } from '../dtos/transfer.dtos';
import { TransferAccessService } from './transfer-access.service';

const MANAGERS = ['SUPER_ADMIN', 'BU_ADMIN', 'STOCK_MANAGER'];

export interface TransferListItem {
  id: string;
  number: string | null;
  status: TransferStatus;
  type: TransferType;
  priority: 'NORMAL' | 'URGENT';
  createdAt: Date;
  submittedAt: Date | null;
  shippedAt: Date | null;
  expectedArrivalDate: Date | null;
  origin: PointRef;
  destination: PointRef;
  interUnit: boolean;
  createdBy: UserRef | null;
  lineCount: number;
  totalQty: number;
  totalValue: number;
  overdue: boolean;
  actions: TransferAction[];
  primaryAction: TransferAction | null;
}

export interface TransferKpis {
  toApprove: number;
  toShip: number;
  inTransit: number;
  overdue: number;
  toReceive: number;
  discrepancies: number;
}

export interface TransferListResult extends Paginated<TransferListItem> {
  tabs: Record<TransferTab, number>;
  kpis: TransferKpis;
}

/** UC-T01 — lista com indicadores, separadores e ação contextual. */
@Injectable()
export class ListTransfersUseCase {
  constructor(
    @Inject(TRANSFER_REPOSITORY) private readonly transfers: ITransferRepository,
    @Inject(STOCK_POINT_SCOPE) private readonly scope: IStockPointScope,
    private readonly access: TransferAccessService,
  ) {}

  async execute(actor: AuthContext, q: ListTransfersQueryDto): Promise<TransferListResult> {
    const viewer = await this.access.viewer(actor);
    const scopeIds = await this.scope.resolve(actor, { businessUnitId: q.businessUnitId, stockPointId: q.stockPointId });
    const now = new Date();

    const shipped = await this.transfers.shippedInScope(viewer.organizationId, scopeIds);
    const overdueIds = shipped
      .filter((s) => isOverdue('SHIPPED', s.shippedAt, s.expectedArrivalDate, s.transitAlertDays, now))
      .map((s) => s.id);

    const base: TransferListFilter = {
      organizationId: viewer.organizationId,
      scopeIds,
      direction: 'ALL',
      page: 1,
      pageSize: 1,
    };
    const kpiWhere = this.kpiCondition(actor, q.kpi, overdueIds);
    const filter: TransferListFilter = {
      ...base,
      direction: q.direction ?? 'ALL',
      kpiWhere: kpiWhere ?? undefined,
      search: q.search?.trim() || undefined,
      from: q.from ? new Date(q.from) : undefined,
      to: q.to ? new Date(new Date(q.to).getTime() + 24 * 3600 * 1000) : undefined,
      originStockPointId: q.originStockPointId,
      destinationStockPointId: q.destinationStockPointId,
      destinationBusinessUnitId: q.destinationBusinessUnitId,
      type: q.type,
      createdById: q.createdById,
      page: q.page,
      pageSize: q.pageSize,
    };
    const isManager = MANAGERS.includes(actor.role);
    const [list, statusCounts, toApprove, toShip, toReceive, discrepancies] = await Promise.all([
      this.transfers.list({ ...filter, statuses: TRANSFER_TABS[q.tab ?? 'ALL'] }),
      this.transfers.statusCounts(filter),
      isManager ? this.transfers.count({ ...base, kpiWhere: { kind: 'TO_APPROVE', excludeCreatorId: actor.userId } }) : Promise.resolve(0),
      this.transfers.count({ ...base, kpiWhere: { kind: 'TO_SHIP' } }),
      this.transfers.count({ ...base, kpiWhere: { kind: 'TO_RECEIVE' } }),
      this.transfers.count({ ...base, kpiWhere: { kind: 'DISCREPANCIES' } }),
    ]);

    const tabs = Object.fromEntries(
      (Object.keys(TRANSFER_TABS) as TransferTab[]).map((tab) => [
        tab,
        TRANSFER_TABS[tab].reduce((sum, s) => sum + (statusCounts[s] ?? 0), 0),
      ]),
    ) as Record<TransferTab, number>;

    const items = list.items.map((r): TransferListItem => {
      const actions = availableActions(viewer, r.facts);
      return {
        id: r.id,
        number: r.number,
        status: r.status,
        type: r.type,
        priority: r.priority,
        createdAt: r.createdAt,
        submittedAt: r.submittedAt,
        shippedAt: r.shippedAt,
        expectedArrivalDate: r.expectedArrivalDate,
        origin: r.origin,
        destination: r.destination,
        interUnit: r.origin.businessUnitId !== r.destination.businessUnitId,
        createdBy: r.createdBy,
        lineCount: r.lineCount,
        totalQty: r.totalQty,
        totalValue: r.totalValue,
        overdue: isOverdue(r.status, r.shippedAt, r.expectedArrivalDate, r.transitAlertDays, now),
        actions,
        primaryAction: primaryAction(actions),
      };
    });

    return {
      ...paginate(items, list.total, q),
      tabs,
      kpis: { toApprove, toShip, inTransit: shipped.length, overdue: overdueIds.length, toReceive, discrepancies },
    };
  }

  private kpiCondition(actor: AuthContext, kpi: ListTransfersQueryDto['kpi'], overdueIds: string[]): KpiCondition | null {
    switch (kpi) {
      case 'TO_APPROVE':
        return { kind: 'TO_APPROVE', excludeCreatorId: actor.userId };
      case 'TO_SHIP':
        return { kind: 'TO_SHIP' };
      case 'IN_TRANSIT':
        return { kind: 'IN_TRANSIT' };
      case 'OVERDUE':
        return { kind: 'IDS', ids: overdueIds };
      case 'TO_RECEIVE':
        return { kind: 'TO_RECEIVE' };
      case 'DISCREPANCIES':
        return { kind: 'DISCREPANCIES' };
      default:
        return null;
    }
  }
}

export interface LotOption {
  lotNumber: string;
  expiryDate: Date;
  quantity: number;
  expired: boolean;
}

export type TransferDetail = Omit<TransferDetailData, 'lines' | 'discrepancies'> & {
  lines: (TransferDetailData['lines'][number] & {
    value: number;
    originStock: (StockSnapshot & { available: number }) | null;
    destinationStock: StockSnapshot | null;
    lotOptions: LotOption[] | null;
    fefo: LotAllocation[] | null;
  })[];
  discrepancies: (TransferDetailData['discrepancies'][number] & {
    options: string[];
    canResolve: boolean;
    canDispute: boolean;
  })[];
  totals: { lines: number; quantity: number; value: number };
  interUnit: boolean;
  overdue: boolean;
  blind: boolean;
  actions: TransferAction[];
  primaryAction: TransferAction | null;
};

/** UC-T01 A1 — detalhe da remessa, com o que é preciso para cada ação disponível. */
@Injectable()
export class GetTransferUseCase {
  constructor(
    @Inject(TRANSFER_REPOSITORY) private readonly transfers: ITransferRepository,
    private readonly access: TransferAccessService,
  ) {}

  async execute(actor: AuthContext, id: string): Promise<TransferDetail> {
    const viewer = await this.access.viewer(actor);
    const data = await this.transfers.getDetail(viewer.organizationId, id);
    if (!data || !this.access.canSee(viewer, data.header)) throw new EntityNotFoundError('Remessa', id);
    const h = data.header;
    const actions = availableActions(viewer, h);
    const productIds = data.lines.map((l) => l.productId);
    const preShipment: TransferStatus[] = ['DRAFT', 'SUBMITTED', 'AWAITING_DESTINATION', 'APPROVED'];
    const showStock = preShipment.includes(h.status);

    const [originStock, destinationStock, lots] = await Promise.all([
      showStock ? this.transfers.stockSnapshots(h.originStockPointId, productIds) : Promise.resolve(null),
      showStock ? this.transfers.stockSnapshots(h.destinationStockPointId, productIds) : Promise.resolve(null),
      actions.includes('SHIP') ? this.transfers.originLots(h.originStockPointId, productIds) : Promise.resolve(null),
    ]);

    // UC-T05 4.1 — receção às cegas: quem só tem acesso ao destino não vê a quantidade expedida.
    const blind =
      h.status === 'SHIPPED' && data.destination.blindReceiving && !viewer.accessiblePointIds.has(h.originStockPointId);
    const reserved = RESERVED_STATUSES.includes(h.status);

    let quantity = 0;
    let value = 0;
    const lines = data.lines.map((l) => {
      const qty = l.shippedQty ?? l.approvedQty ?? l.requestedQty;
      const unitCost = l.unitCost ?? l.product.costPrice;
      quantity += qty;
      value += qty * unitCost;
      const o = originStock?.get(l.productId) ?? null;
      const lotList = lots?.get(l.productId) ?? null;
      return {
        ...l,
        shippedQty: blind ? null : l.shippedQty,
        lots: blind ? l.lots.map((x) => ({ ...x, shippedQty: 0 })) : l.lots,
        value: Math.round(qty * unitCost * 100) / 100,
        originStock: o
          ? {
              ...o,
              // A reserva desta remessa já está incluída no reservado; para a aprovação mostra-se o disponível "antes" dela.
              available: Math.max(o.quantity - o.reserved + (reserved ? (l.approvedQty ?? 0) : 0), 0),
            }
          : null,
        destinationStock: destinationStock?.get(l.productId) ?? null,
        lotOptions: lotList ? lotList.map((x) => ({ ...x, expired: isExpired(x.expiryDate) })) : null,
        fefo: lotList && l.product.tracksExpiry ? allocateFefo(lotList, l.approvedQty ?? 0).allocations : null,
      };
    });

    const canResolve = actions.includes('RESOLVE');
    const isArbiter = (() => {
      try {
        this.access.assertArbiter(actor, h);
        return true;
      } catch (e) {
        if (e instanceof AccessDeniedError) return false;
        throw e;
      }
    })();

    return {
      ...data,
      lines,
      discrepancies: data.discrepancies.map((d) => ({
        ...d,
        options: [...RESOLUTIONS_BY_TYPE[d.type]],
        canResolve: canResolve && (d.status === 'OPEN' || (d.status === 'DISPUTED' && isArbiter)),
        canDispute: canResolve && d.status === 'OPEN',
      })),
      totals: { lines: lines.length, quantity: Math.round(quantity * 1000) / 1000, value: Math.round(value * 100) / 100 },
      interUnit: h.originBusinessUnitId !== h.destinationBusinessUnitId,
      overdue: isOverdue(h.status, h.shippedAt, h.expectedArrivalDate, data.origin.transitAlertDays),
      blind,
      actions,
      primaryAction: primaryAction(actions),
    };
  }
}

export interface TransferPointOption {
  id: string;
  code: string;
  name: string;
  businessUnitId: string;
  businessUnitCode: string;
  businessUnitName: string;
}

/** UC-T02 2.1/2.2 — origens acessíveis e destinos de toda a Organização. */
@Injectable()
export class TransferPointsUseCase {
  constructor(
    @Inject(TRANSFER_REPOSITORY) private readonly transfers: ITransferRepository,
    private readonly access: TransferAccessService,
  ) {}

  async execute(actor: AuthContext): Promise<{ origins: TransferPointOption[]; destinations: TransferPointOption[] }> {
    const viewer = await this.access.viewer(actor);
    const points = await this.transfers.points(viewer.organizationId);
    const usable = (p: PointInfo) => p.active && p.businessUnitActive;
    const toOption = (p: PointInfo): TransferPointOption => ({
      id: p.id,
      code: p.code,
      name: p.name,
      businessUnitId: p.businessUnitId,
      businessUnitCode: p.businessUnitCode,
      businessUnitName: p.businessUnitName,
    });
    return {
      origins: points.filter((p) => usable(p) && p.canSendTransfers && viewer.accessiblePointIds.has(p.id)).map(toOption),
      destinations: points.filter((p) => usable(p) && p.canReceiveTransfers).map(toOption),
    };
  }
}

/** UC-T02 3 — pesquisa de produtos com stock na origem e no destino. */
@Injectable()
export class TransferProductsUseCase {
  constructor(
    @Inject(TRANSFER_REPOSITORY) private readonly transfers: ITransferRepository,
    private readonly access: TransferAccessService,
  ) {}

  async execute(actor: AuthContext, q: TransferProductsQueryDto): Promise<(ProductCandidate & { available: number })[]> {
    const viewer = await this.access.viewer(actor);
    if (!viewer.accessiblePointIds.has(q.originStockPointId)) {
      throw new AccessDeniedError('Não tem acesso ao ponto de origem');
    }
    if (q.destinationStockPointId) {
      const [dest] = await this.transfers.points(viewer.organizationId, [q.destinationStockPointId]);
      if (!dest) throw new EntityNotFoundError('Ponto de Stock', q.destinationStockPointId);
    }
    if (!q.search && !q.productIds?.length) return [];
    const rows = await this.transfers.productCandidates({
      organizationId: AccessPolicy.organizationOf(actor),
      originStockPointId: q.originStockPointId,
      destinationStockPointId: q.destinationStockPointId,
      search: q.search,
      productIds: q.productIds,
    });
    // Lotes expirados não contam como disponível (são recusados na aprovação e na expedição).
    return rows.map((r) => ({ ...r, available: Math.max(r.origin.quantity - r.origin.reserved - r.originExpired, 0) }));
  }
}
