import { Inject, Injectable } from '@nestjs/common';
import { Paginated, paginate } from '@/shared/application/dtos/pagination.dto';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { IStockPointScope, STOCK_POINT_SCOPE } from '@/shared/application/ports/stock-point-scope.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { AccessDeniedError, EntityNotFoundError, InvalidDataError } from '@/shared/domain/errors/domain.error';
import {
  CATEGORY_REPOSITORY,
  ICategoryRepository,
  IProductRepository,
  PRODUCT_REPOSITORY,
} from '@/modules/catalog/domain/catalog-repository.interfaces';
import { EXPIRY_KPI_DAYS, suggestedReplenishment } from '../../domain/stock-status';
import {
  IStockQueryRepository,
  KardexSummary,
  LotRow,
  MovementLedgerRow,
  MovementRow,
  PendingTransferCounts,
  PointValueRow,
  ProductPointStockRow,
  STOCK_QUERY_REPOSITORY,
  StockCounts,
  StockGrain,
  StockRow,
} from '../../domain/stock-query.repository.interface';
import { ListMovementsQueryDto, ListStockQueryDto, SetStockParametersDto, StockContextQueryDto } from '../dtos/stock.dtos';

export interface StockListResult extends Paginated<StockRow & { suggestedQty: number }> {
  context: { stockPointCount: number };
  /** Cartão de resumo: valor e repartição por estado de todo o contexto (sem filtros). */
  summary: StockCounts;
  /** Contadores dos separadores (com os filtros aplicados, exceto o separador). */
  tabs: StockCounts;
}

export interface DashboardResult extends StockListResult {
  kpis: { low: number; out: number; excess: number; expiringLots: number };
  pendingTransfers: PendingTransferCounts;
  valueByPoint: PointValueRow[];
  generatedAt: Date;
}

/** Serviço comum a UC-S06 e UC-S07: aplica o âmbito e devolve lista + contadores. */
@Injectable()
export class StockListingService {
  constructor(
    @Inject(STOCK_QUERY_REPOSITORY) private readonly stock: IStockQueryRepository,
    @Inject(STOCK_POINT_SCOPE) private readonly scope: IStockPointScope,
    @Inject(CATEGORY_REPOSITORY) private readonly categories: ICategoryRepository,
  ) {}

  async run(actor: AuthContext, query: ListStockQueryDto, grain: StockGrain): Promise<{ result: StockListResult; stockPointIds: string[] }> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const stockPointIds = await this.scope.resolve(actor, {
      businessUnitId: query.businessUnitId,
      stockPointId: query.stockPointId,
    });

    let categoryIds: string[] | undefined;
    if (query.categoryId) {
      const all = await this.categories.listAll(organizationId);
      categoryIds = [query.categoryId, ...all.filter((c) => c.parentId === query.categoryId).map((c) => c.id)];
    }
    if (query.minValue !== undefined && query.maxValue !== undefined && query.minValue > query.maxValue) {
      throw new InvalidDataError('O valor mínimo não pode ser superior ao máximo');
    }
    const lastMovementTo = query.to ? new Date(new Date(query.to).getTime() + 24 * 3600 * 1000) : undefined;

    const filters = {
      organizationId,
      stockPointIds,
      grain,
      search: query.search?.trim() || undefined,
      categoryIds,
      supplierId: query.supplierId,
      tracksExpiry: query.tracksExpiry,
      productStatus: query.status,
      lastMovementFrom: query.from ? new Date(query.from) : undefined,
      lastMovementTo,
      minValue: query.minValue,
      maxValue: query.maxValue,
    };

    const [page, tabs, summary] = await Promise.all([
      this.stock.list({ ...filters, tab: query.tab, sort: query.sort, order: query.order, page: query.page, pageSize: query.pageSize }),
      this.stock.counts(filters),
      this.stock.counts({ organizationId, stockPointIds, grain }),
    ]);

    const items = page.items.map((r) => ({ ...r, suggestedQty: suggestedReplenishment(r) }));
    return {
      stockPointIds,
      result: { ...paginate(items, page.total, query), context: { stockPointCount: stockPointIds.length }, summary, tabs },
    };
  }
}

/** UC-S06 — Consultar Stock (lista agregada por produto no contexto ativo). */
@Injectable()
export class ListStockUseCase {
  constructor(private readonly listing: StockListingService) {}

  async execute(actor: AuthContext, query: ListStockQueryDto): Promise<StockListResult> {
    return (await this.listing.run(actor, query, 'product')).result;
  }
}

/** UC-S07 — Dashboard (produto × ponto, KPIs e widgets). */
@Injectable()
export class GetDashboardUseCase {
  constructor(
    private readonly listing: StockListingService,
    @Inject(STOCK_QUERY_REPOSITORY) private readonly stock: IStockQueryRepository,
  ) {}

  async execute(actor: AuthContext, query: ListStockQueryDto): Promise<DashboardResult> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const { result, stockPointIds } = await this.listing.run(actor, query, 'point');
    const [expiringLots, pendingTransfers, valueByPoint] = await Promise.all([
      this.stock.expiringLotsCount(stockPointIds, EXPIRY_KPI_DAYS),
      this.stock.pendingTransfers(organizationId, stockPointIds),
      this.stock.valueByPoint(stockPointIds),
    ]);
    return {
      ...result,
      kpis: { low: result.summary.low, out: result.summary.out, excess: result.summary.excess, expiringLots },
      pendingTransfers,
      valueByPoint,
      generatedAt: new Date(),
    };
  }
}

export interface ProductStockDetail {
  productId: string;
  points: ProductPointStockRow[];
  lots: LotRow[];
  movements: MovementRow[];
}

/** UC-S06 A1 — Stock do produto por ponto, lotes e últimos movimentos. */
@Injectable()
export class GetProductStockUseCase {
  constructor(
    @Inject(STOCK_QUERY_REPOSITORY) private readonly stock: IStockQueryRepository,
    @Inject(STOCK_POINT_SCOPE) private readonly scope: IStockPointScope,
    @Inject(PRODUCT_REPOSITORY) private readonly products: IProductRepository,
  ) {}

  async execute(actor: AuthContext, productId: string, context: StockContextQueryDto): Promise<ProductStockDetail> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const product = await this.products.findById(organizationId, productId);
    if (!product) throw new EntityNotFoundError('Product', productId);
    const ids = await this.scope.resolve(actor, context);
    const [points, lots, movements] = await Promise.all([
      this.stock.productByPoint(organizationId, productId, ids),
      this.stock.lots(productId, ids),
      this.stock.lastMovements(productId, ids, 10),
    ]);
    return { productId, points, lots, movements };
  }
}

/** UC-S02 A2 / UC-S06 A2.3 — Definir mínimo/máximo por produto e ponto de stock. */
@Injectable()
export class SetStockParametersUseCase {
  constructor(
    @Inject(STOCK_QUERY_REPOSITORY) private readonly stock: IStockQueryRepository,
    @Inject(STOCK_POINT_SCOPE) private readonly scope: IStockPointScope,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
  ) {}

  async execute(actor: AuthContext, dto: SetStockParametersDto): Promise<{ updated: number }> {
    const organizationId = AccessPolicy.organizationOf(actor);
    AccessPolicy.assertCanManageStock(actor);

    const allowed = new Set(await this.scope.resolve(actor));
    const keys = new Set<string>();
    for (const item of dto.items) {
      if (!allowed.has(item.stockPointId)) throw new AccessDeniedError('Não tem acesso a um dos pontos de stock indicados');
      const key = `${item.stockPointId}:${item.productId}`;
      if (keys.has(key)) throw new InvalidDataError('Linhas repetidas para o mesmo produto e ponto');
      keys.add(key);
      if (item.minStock != null && item.maxStock != null && item.maxStock <= item.minStock) {
        throw new InvalidDataError('O stock máximo tem de ser superior ao mínimo', 'INVALID_MAX_STOCK');
      }
    }
    const productIds = [...new Set(dto.items.map((i) => i.productId))];
    const existing = new Set(await this.stock.existingProductIds(organizationId, productIds));
    const missing = productIds.find((id) => !existing.has(id));
    if (missing) throw new EntityNotFoundError('Product', missing);

    const items = dto.items.map((i) => ({ ...i, minStock: i.minStock ?? null, maxStock: i.maxStock ?? null }));
    await this.stock.upsertParameters(organizationId, items);
    await this.audit.record({
      organizationId,
      userId: actor.userId,
      action: 'STOCK_PARAMETERS_UPDATED',
      entityType: 'StockBalance',
      after: items,
    });
    return { updated: items.length };
  }
}

export interface MovementListResult extends Paginated<MovementLedgerRow> {
  period: { from: Date; to: Date };
  /** Presente quando filtrado por um único produto e ponto (UC-S10 4). */
  kardex: KardexSummary | null;
}

/** UC-S10 — Consultar Movimentos de Stock (Kardex). */
@Injectable()
export class ListMovementsUseCase {
  constructor(
    @Inject(STOCK_QUERY_REPOSITORY) private readonly stock: IStockQueryRepository,
    @Inject(STOCK_POINT_SCOPE) private readonly scope: IStockPointScope,
    @Inject(CATEGORY_REPOSITORY) private readonly categories: ICategoryRepository,
  ) {}

  async execute(actor: AuthContext, q: ListMovementsQueryDto): Promise<MovementListResult> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const stockPointIds = await this.scope.resolve(actor, { businessUnitId: q.businessUnitId, stockPointId: q.stockPointId });
    const day = 24 * 3600 * 1000;
    const to = q.to ? new Date(new Date(q.to).getTime() + day) : new Date(Date.now() + 1000);
    const from = q.from ? new Date(q.from) : new Date(to.getTime() - 30 * day);
    if (from >= to) throw new InvalidDataError('A data inicial tem de ser anterior à data final');

    let categoryIds: string[] | undefined;
    if (q.categoryId) {
      const all = await this.categories.listAll(organizationId);
      categoryIds = [q.categoryId, ...all.filter((c) => c.parentId === q.categoryId).map((c) => c.id)];
    }
    const kardexMode = !!q.productId && stockPointIds.length === 1 && !!q.stockPointId;
    const [page, kardex] = await Promise.all([
      this.stock.movements({
        organizationId,
        stockPointIds,
        from,
        to,
        productId: q.productId,
        categoryIds,
        types: q.type,
        direction: q.direction,
        document: q.document,
        userId: q.userId,
        // Kardex lê-se do mais antigo para o mais recente; a lista geral do mais recente primeiro.
        order: kardexMode ? 'asc' : 'desc',
        page: q.page,
        pageSize: q.pageSize,
      }),
      kardexMode ? this.stock.kardex(q.stockPointId!, q.productId!, from, to) : Promise.resolve(null),
    ]);
    return { ...paginate(page.items, page.total, q), period: { from, to }, kardex };
  }
}
