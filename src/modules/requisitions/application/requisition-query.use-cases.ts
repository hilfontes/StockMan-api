import { Inject, Injectable } from '@nestjs/common';
import { Paginated, paginate } from '@/shared/application/dtos/pagination.dto';
import { IStockPointScope, STOCK_POINT_SCOPE } from '@/shared/application/ports/stock-point-scope.port';
import { AuthContext } from '@/shared/domain/auth-context';
import { EntityNotFoundError } from '@/shared/domain/errors/domain.error';
import {
  REQUESTER_ROLES,
  REQUISITION_STATUSES,
  RequisitionAction,
  RequisitionStatus,
  SUPPLIER_ROLES,
  availableActions,
  canSee,
  canSeeSupplyingStock,
  remainingOf,
  sides,
} from '../domain/requisition-policy';
import {
  IRequisitionRepository,
  PointInfo,
  PointRef,
  REQUISITION_REPOSITORY,
  RequisitionDetailData,
  RequisitionListFilter,
  RequisitionListRow,
  StockSnapshot,
} from '../domain/requisition-repository.interface';
import { ListRequisitionsQueryDto, RequisitionCountsQueryDto, RequisitionProductsQueryDto } from './requisition.dtos';
import { RequisitionAccessService, SupplyingAvailability, availabilityOf } from './requisition-access.service';

const r3 = (n: number) => Math.round(n * 1000) / 1000;

export type RequisitionListItem = Omit<RequisitionListRow, 'facts'> & {
  interUnit: boolean;
  remainingQty: number;
  /** Lado do utilizador nesta requisição. */
  side: 'REQUESTING' | 'SUPPLYING' | 'BOTH';
  actions: RequisitionAction[];
};

export interface RequisitionKpis {
  toFulfil: number;
  awaiting: number;
  drafts: number;
  urgent: number;
}

export interface RequisitionListResult extends Paginated<RequisitionListItem> {
  statusCounts: Record<RequisitionStatus | 'ALL', number>;
  kpis: RequisitionKpis;
}

/** UC-T09 — lista com separadores (minhas / a atender / todas), estados e indicadores. */
@Injectable()
export class ListRequisitionsUseCase {
  constructor(
    @Inject(REQUISITION_REPOSITORY) private readonly repo: IRequisitionRepository,
    @Inject(STOCK_POINT_SCOPE) private readonly scope: IStockPointScope,
    private readonly access: RequisitionAccessService,
  ) {}

  async execute(actor: AuthContext, q: ListRequisitionsQueryDto): Promise<RequisitionListResult> {
    const viewer = await this.access.viewer(actor);
    const scopeIds = await this.scope.resolve(actor, { businessUnitId: q.businessUnitId, stockPointId: q.stockPointId });
    const filter: RequisitionListFilter = {
      organizationId: viewer.organizationId,
      scopeIds,
      tab: q.tab ?? 'ALL',
      status: q.status,
      kpi: q.kpi,
      priority: q.priority,
      requestingStockPointId: q.requestingStockPointId,
      supplyingStockPointId: q.supplyingStockPointId,
      search: q.search?.trim() || undefined,
      page: q.page,
      pageSize: q.pageSize,
    };
    const base = { organizationId: viewer.organizationId, scopeIds, tab: 'ALL' as const };
    const isSupplier = SUPPLIER_ROLES.includes(actor.role);
    const [list, counts, toFulfil, awaiting, drafts, urgent] = await Promise.all([
      this.repo.list(filter),
      this.repo.statusCounts(filter),
      isSupplier ? this.repo.count({ ...base, kpi: 'TO_FULFIL' }) : Promise.resolve(0),
      this.repo.count({ ...base, kpi: 'AWAITING' }),
      this.repo.count({ ...base, kpi: 'DRAFTS' }),
      this.repo.count({ ...base, kpi: 'URGENT' }),
    ]);

    const statusCounts = Object.fromEntries([
      ['ALL', Object.values(counts).reduce((s, n) => s + (n ?? 0), 0)],
      ...REQUISITION_STATUSES.map((s) => [s, counts[s] ?? 0]),
    ]) as Record<RequisitionStatus | 'ALL', number>;

    const items = list.items.map(({ facts, ...r }): RequisitionListItem => {
      const atRequesting = viewer.accessiblePointIds.has(r.requesting.id);
      const atSupplying = viewer.accessiblePointIds.has(r.supplying.id);
      return {
        ...r,
        interUnit: r.requesting.businessUnitId !== r.supplying.businessUnitId,
        remainingQty: r3(facts.lines.reduce((s, l) => s + remainingOf(l), 0)),
        side: atRequesting && atSupplying ? 'BOTH' : atRequesting ? 'REQUESTING' : 'SUPPLYING',
        actions: availableActions(viewer, facts),
      };
    });
    return { ...paginate(items, list.total, q), statusCounts, kpis: { toFulfil, awaiting, drafts, urgent } };
  }
}

/** Contador do menu (00-visao-geral 4.2): requisições por atender nos pontos fornecedores do utilizador. */
@Injectable()
export class RequisitionCountsUseCase {
  constructor(
    @Inject(REQUISITION_REPOSITORY) private readonly repo: IRequisitionRepository,
    @Inject(STOCK_POINT_SCOPE) private readonly scope: IStockPointScope,
    private readonly access: RequisitionAccessService,
  ) {}

  async execute(actor: AuthContext, q: RequisitionCountsQueryDto): Promise<{ toFulfil: number }> {
    const viewer = await this.access.viewer(actor);
    if (!SUPPLIER_ROLES.includes(actor.role)) return { toFulfil: 0 };
    const scopeIds = await this.scope.resolve(actor, { businessUnitId: q.businessUnitId, stockPointId: q.stockPointId });
    const toFulfil = await this.repo.count({ organizationId: viewer.organizationId, scopeIds, tab: 'ALL', kpi: 'TO_FULFIL' });
    return { toFulfil };
  }
}

export type RequisitionDetail = Omit<RequisitionDetailData, 'lines'> & {
  lines: (RequisitionDetailData['lines'][number] & {
    remaining: number;
    supplyingStock: SupplyingAvailability;
    /** Stock no ponto requisitante (só com acesso a esse ponto). */
    requestingStock: StockSnapshot | null;
    /** Proposta para o atendimento: min(saldo, disponível). */
    suggestedQty: number | null;
  })[];
  totals: { lines: number; requested: number; fulfilled: number; closed: number; remaining: number };
  interUnit: boolean;
  side: { requester: boolean; supplier: boolean };
  actions: RequisitionAction[];
};

/** UC-T09 — detalhe com linhas, disponibilidade no fornecedor, remessas ligadas e histórico. */
@Injectable()
export class GetRequisitionUseCase {
  constructor(
    @Inject(REQUISITION_REPOSITORY) private readonly repo: IRequisitionRepository,
    private readonly access: RequisitionAccessService,
  ) {}

  async execute(actor: AuthContext, id: string): Promise<RequisitionDetail> {
    const viewer = await this.access.viewer(actor);
    const data = await this.repo.getDetail(viewer.organizationId, id);
    if (!data || !canSee(viewer, data.header)) throw new EntityNotFoundError('Requisição', id);
    const h = data.header;
    const productIds = data.lines.map((l) => l.productId);
    const detailed = canSeeSupplyingStock(viewer, data.supplying);
    const seesRequesting = viewer.accessiblePointIds.has(h.requestingStockPointId);
    const [supplying, requesting] = await Promise.all([
      this.repo.stockSnapshots(h.supplyingStockPointId, productIds),
      seesRequesting ? this.repo.stockSnapshots(h.requestingStockPointId, productIds) : Promise.resolve(null),
    ]);

    const totals = { lines: data.lines.length, requested: 0, fulfilled: 0, closed: 0, remaining: 0 };
    const lines = data.lines.map((l) => {
      const remaining = remainingOf(l);
      const stock = availabilityOf(supplying.get(l.productId), detailed);
      totals.requested += l.requestedQty;
      totals.fulfilled += l.fulfilledQty;
      totals.closed += l.closedQty;
      totals.remaining += remaining;
      return {
        ...l,
        remaining,
        supplyingStock: stock,
        requestingStock: requesting?.get(l.productId) ?? null,
        suggestedQty: stock.detailed ? r3(Math.min(remaining, stock.available)) : null,
      };
    });
    return {
      ...data,
      lines,
      totals: { lines: totals.lines, requested: r3(totals.requested), fulfilled: r3(totals.fulfilled), closed: r3(totals.closed), remaining: r3(totals.remaining) },
      interUnit: h.requestingBusinessUnitId !== h.supplyingBusinessUnitId,
      side: sides(viewer, h),
      actions: availableActions(viewer, h),
    };
  }
}

export type RequisitionPointOption = PointRef & {
  accessible: boolean;
  /** Vê as quantidades em stock deste ponto ao requisitar (senão só Disponível/Indisponível). */
  stockVisible: boolean;
};

/** Passo 2 — pontos requisitantes (acessíveis) e fornecedores (qualquer ponto ativo da Organização). */
@Injectable()
export class RequisitionPointsUseCase {
  constructor(
    @Inject(REQUISITION_REPOSITORY) private readonly repo: IRequisitionRepository,
    private readonly access: RequisitionAccessService,
  ) {}

  async execute(actor: AuthContext): Promise<{ requesting: RequisitionPointOption[]; supplying: RequisitionPointOption[] }> {
    const viewer = await this.access.viewer(actor);
    const points = await this.repo.points(viewer.organizationId);
    const usable = (p: PointInfo) => p.active && p.businessUnitActive;
    const toOption = (p: PointInfo): RequisitionPointOption => ({
      id: p.id,
      code: p.code,
      name: p.name,
      businessUnitId: p.businessUnitId,
      businessUnitCode: p.businessUnitCode,
      businessUnitName: p.businessUnitName,
      accessible: viewer.accessiblePointIds.has(p.id),
      stockVisible: canSeeSupplyingStock(viewer, p),
    });
    return {
      requesting: REQUESTER_ROLES.includes(actor.role)
        ? points.filter((p) => usable(p) && p.canReceiveTransfers && viewer.accessiblePointIds.has(p.id)).map(toOption)
        : [],
      supplying: points.filter((p) => usable(p) && p.canSendTransfers).map(toOption),
    };
  }
}

export interface RequisitionProductCandidate {
  id: string;
  sku: string;
  name: string;
  unitCode: string;
  barcodes: string[];
  packagings: { name: string; factor: number }[];
  supplying: SupplyingAvailability;
  requesting: StockSnapshot | null;
}

/** Passo 2.2/3 — pesquisa de produtos com a disponibilidade no fornecedor (detalhe conforme canSeeSupplyingStock). */
@Injectable()
export class RequisitionProductsUseCase {
  constructor(
    @Inject(REQUISITION_REPOSITORY) private readonly repo: IRequisitionRepository,
    private readonly access: RequisitionAccessService,
  ) {}

  async execute(actor: AuthContext, q: RequisitionProductsQueryDto): Promise<RequisitionProductCandidate[]> {
    const viewer = await this.access.viewer(actor);
    // Pontos de outra Organização nem são encontrados (regra 7.12).
    const [supplying] = await this.repo.points(viewer.organizationId, [q.supplyingStockPointId]);
    if (!supplying) throw new EntityNotFoundError('Ponto de Stock', q.supplyingStockPointId);
    const seesRequesting = !!q.requestingStockPointId && viewer.accessiblePointIds.has(q.requestingStockPointId);
    const products = await this.repo.catalogCandidates(viewer.organizationId, { search: q.search, productIds: q.productIds });
    const ids = products.map((p) => p.id);
    const detailed = canSeeSupplyingStock(viewer, supplying);
    const [supplyingStock, requestingStock] = await Promise.all([
      this.repo.stockSnapshots(supplying.id, ids),
      seesRequesting ? this.repo.stockSnapshots(q.requestingStockPointId!, ids) : Promise.resolve(null),
    ]);
    return products.map((p) => ({
      ...p,
      supplying: availabilityOf(supplyingStock.get(p.id), detailed),
      requesting: requestingStock?.get(p.id) ?? null,
    }));
  }
}
