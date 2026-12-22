import { Inject, Injectable } from '@nestjs/common';
import { Paginated, paginate } from '@/shared/application/dtos/pagination.dto';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { IStockPointScope, STOCK_POINT_SCOPE } from '@/shared/application/ports/stock-point-scope.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { AccessDeniedError, EntityNotFoundError, InvalidDataError } from '@/shared/domain/errors/domain.error';
import { DEFAULT_CUSTOMER, SaleAction, canCancelSales, canSell, lineAmounts, saleActions, saleTotals, taxRateFor } from '../domain/sale-policy';
import { ISaleRepository, NewSaleLine, SALE_REPOSITORY, SaleDetailData, SaleKpis, SaleListRow, SalePoint, SaleProduct } from '../domain/sale-repository.interface';
import { CreateSaleDto, ListSalesQueryDto, SaleProductsQueryDto } from './sale.dtos';

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export interface SaleListResult extends Paginated<SaleListRow> {
  kpis: SaleKpis;
}

export type SaleDetail = SaleDetailData & {
  actions: SaleAction[];
  /** Margem bruta: base tributável − custo das mercadorias */
  margin: number;
};

/** UC-S16 — Vendas por ponto de stock (só quem tem a permissão "Vender"). */
@Injectable()
export class SaleUseCases {
  constructor(
    @Inject(SALE_REPOSITORY) private readonly repo: ISaleRepository,
    @Inject(STOCK_POINT_SCOPE) private readonly scope: IStockPointScope,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
  ) {}

  private async log(actor: AuthContext, action: string, id: string, after?: unknown) {
    await this.audit.record({ organizationId: actor.organizationId, userId: actor.userId, action, entityType: 'Sale', entityId: id, after });
  }

  private assertSeller(actor: AuthContext): string {
    const organizationId = AccessPolicy.organizationOf(actor);
    if (!canSell(actor)) throw new AccessDeniedError('Não tem permissão para vender. Peça ao administrador a permissão "Vender".');
    return organizationId;
  }

  /** Pontos de stock ativos, que vendem e a que o utilizador tem acesso. */
  async points(actor: AuthContext): Promise<SalePoint[]> {
    const organizationId = this.assertSeller(actor);
    const ids = await this.scope.resolve(actor);
    return (await this.repo.points(organizationId, ids)).filter((p) => p.active && p.sellable);
  }

  private async sellablePoint(actor: AuthContext, organizationId: string, stockPointId: string): Promise<SalePoint> {
    const accessible = new Set(await this.scope.resolve(actor));
    const [point] = accessible.has(stockPointId) ? await this.repo.points(organizationId, [stockPointId]) : [];
    if (!point) throw new EntityNotFoundError('Ponto de Stock', stockPointId);
    if (!point.active) throw new InvalidDataError(`O ponto "${point.name}" está inativo`);
    if (!point.sellable) throw new InvalidDataError(`O ponto "${point.name}" não está configurado para vender`, 'POINT_NOT_SELLABLE');
    return point;
  }

  async products(actor: AuthContext, q: SaleProductsQueryDto): Promise<SaleProduct[]> {
    const organizationId = this.assertSeller(actor);
    await this.sellablePoint(actor, organizationId, q.stockPointId);
    if (!q.search && !q.productIds?.length) return [];
    return this.repo.products({ organizationId, stockPointId: q.stockPointId, search: q.search, productIds: q.productIds });
  }

  async list(actor: AuthContext, q: ListSalesQueryDto): Promise<SaleListResult> {
    const organizationId = this.assertSeller(actor);
    const contextIds = await this.scope.resolve(actor, { businessUnitId: q.businessUnitId, stockPointId: q.stockPointId });
    const scopeIds = q.pointId ? contextIds.filter((id) => id === q.pointId) : contextIds;
    const now = new Date();
    const [list, kpis] = await Promise.all([
      this.repo.list({
        organizationId,
        scopeIds,
        status: q.saleStatus,
        paymentMethod: q.paymentMethod,
        search: q.search?.trim() || undefined,
        from: q.from ? new Date(q.from) : undefined,
        to: q.to ? new Date(q.to) : undefined,
        page: q.page,
        pageSize: q.pageSize,
      }),
      this.repo.kpis(organizationId, contextIds, new Date(now.getFullYear(), now.getMonth(), now.getDate()), new Date(now.getFullYear(), now.getMonth(), 1)),
    ]);
    return { ...paginate(list.items, list.total, q), kpis };
  }

  async get(actor: AuthContext, id: string): Promise<SaleDetail> {
    const organizationId = this.assertSeller(actor);
    const accessible = new Set(await this.scope.resolve(actor));
    const data = await this.repo.detail(organizationId, id);
    if (!data || !accessible.has(data.sale.stockPointId)) throw new EntityNotFoundError('Venda', id);
    return { ...data, actions: saleActions(actor, data.sale), margin: r2(data.sale.netTotal - data.sale.costTotal) };
  }

  /** Regista a venda e dá saída imediata do stock. */
  async create(actor: AuthContext, dto: CreateSaleDto): Promise<{ id: string; number: string }> {
    const organizationId = this.assertSeller(actor);
    const point = await this.sellablePoint(actor, organizationId, dto.stockPointId);
    const ids = dto.lines.map((l) => l.productId);
    if (new Set(ids).size !== ids.length) throw new InvalidDataError('Há produtos repetidos: junte as quantidades numa só linha');
    const products = new Map((await this.repo.products({ organizationId, stockPointId: point.id, productIds: ids })).map((p) => [p.id, p]));

    const lines: NewSaleLine[] = dto.lines.map((l) => {
      const p = products.get(l.productId);
      if (!p) throw new EntityNotFoundError('Produto', l.productId);
      if (!p.active) throw new InvalidDataError(`O produto "${p.name}" está inativo`, 'PRODUCT_INACTIVE');
      const quantity = Math.round(l.quantity * 1000) / 1000;
      const input = { quantity, unitPrice: l.unitPrice, discountPct: l.discountPct ?? 0, taxRate: taxRateFor(p.vatRate, point.taxRate) };
      return {
        ...input,
        ...lineAmounts(input, point.pricesIncludeTax),
        productId: p.id,
        productName: p.name,
        tracksExpiry: p.tracksExpiry,
        unitCost: p.costPrice,
      };
    });
    const totals = saleTotals(lines);
    const costTotal = r2(lines.reduce((s, l) => s + l.quantity * l.unitCost, 0));
    const customerName = dto.customerName?.trim() || DEFAULT_CUSTOMER;

    const result = await this.repo.create({
      organizationId,
      point,
      actorId: actor.userId,
      customerName,
      customerNif: dto.customerNif?.trim() || null,
      customerPhone: dto.customerPhone?.trim() || null,
      paymentMethod: dto.paymentMethod,
      notes: dto.notes?.trim() || null,
      pricesIncludeTax: point.pricesIncludeTax,
      lines,
      totals,
      costTotal,
    });
    await this.log(actor, 'SALE_ISSUED', result.id, {
      number: result.number,
      stockPointId: point.id,
      customerName,
      paymentMethod: dto.paymentMethod,
      lines: lines.length,
      total: totals.total,
    });
    return result;
  }

  /** Anula a venda e devolve o stock (Gestor de Stock, Admin da UN ou Super Admin com "Vender"). */
  async cancel(actor: AuthContext, id: string, reason: string): Promise<void> {
    const sale = await this.get(actor, id);
    if (!canCancelSales(actor)) throw new AccessDeniedError('Só o Gestor de Stock, o Administrador da UN ou o Super Admin podem anular vendas');
    if (sale.sale.status !== 'ISSUED') throw new InvalidDataError('A venda já está anulada');
    await this.repo.cancel(sale.sale.organizationId, id, actor.userId, reason.trim());
    await this.log(actor, 'SALE_CANCELLED', id, { number: sale.sale.number, total: sale.sale.total, reason: reason.trim() });
  }

  /** Associa o número da fatura emitida no programa certificado. */
  async setFiscalDocument(actor: AuthContext, id: string, fiscalDocumentNumber: string | undefined): Promise<void> {
    const sale = await this.get(actor, id);
    if (!sale.actions.includes('SET_FISCAL_DOCUMENT')) throw new InvalidDataError('Só é possível indicar a fatura em vendas não anuladas');
    const value = fiscalDocumentNumber?.trim() || null;
    await this.repo.setFiscalDocument(sale.sale.organizationId, id, actor.userId, value);
    await this.log(actor, 'SALE_FISCAL_DOCUMENT_SET', id, { number: sale.sale.number, before: sale.sale.fiscalDocumentNumber, after: value });
  }
}
