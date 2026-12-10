import { Inject, Injectable } from '@nestjs/common';
import { Paginated, paginate } from '@/shared/application/dtos/pagination.dto';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { INotifier, NOTIFIER, NotificationType, RecipientSpec } from '@/shared/application/ports/notifier.port';
import { IStockPointScope, STOCK_POINT_SCOPE } from '@/shared/application/ports/stock-point-scope.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { AccessDeniedError, EntityNotFoundError, InvalidDataError } from '@/shared/domain/errors/domain.error';
import { InsufficientStockError } from '@/shared/domain/errors/stock.errors';
import {
  ADJUSTMENT_TABS,
  AdjustmentAction,
  AdjustmentDirection,
  AdjustmentStatus,
  AdjustmentTab,
  actionDeniedMessage,
  adjustmentActions,
  adjustmentTotal,
  approvalBlocker,
  canCreateAdjustments,
  dayOf,
  isAutoApproved,
  lineValue,
  lotKey,
  outShortfalls,
  resolveLineLot,
} from '../domain/adjustment-policy';
import {
  ADJUSTMENT_REPOSITORY,
  AdjustmentDetailData,
  AdjustmentHeaderData,
  AdjustmentKpis,
  AdjustmentLineData,
  AdjustmentListRow,
  AdjustmentPoint,
  AdjustmentProduct,
  AdjustmentState,
  IAdjustmentRepository,
  PointLot,
  ProductCandidate,
} from '../domain/adjustment-repository.interface';
import { AdjustmentProductsQueryDto, ListAdjustmentsQueryDto, SaveAdjustmentDto } from './adjustment.dtos';

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Dia local (AAAA-MM-DD) — referência para "expirado" (validade anterior a hoje). */
function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export interface AdjustmentListResult extends Paginated<AdjustmentListRow & { actions: AdjustmentAction[] }> {
  tabs: Record<AdjustmentTab, number>;
  kpis: AdjustmentKpis;
}

export type CandidateView = Omit<ProductCandidate, 'lots'> & {
  available: number;
  lots: (PointLot & { expired: boolean })[];
};

export type AdjustmentDetail = Omit<AdjustmentDetailData, 'adjustment'> & {
  adjustment: Omit<AdjustmentDetailData['adjustment'], 'lines'> & {
    lines: (AdjustmentDetailData['adjustment']['lines'][number] & {
      product: AdjustmentProduct;
      value: number;
      /** Stock atual no ponto (rascunho/submetido): disponível = físico − reservado. */
      stock: { quantity: number; reserved: number; available: number; lotQuantity: number | null } | null;
      expired: boolean;
    })[];
  };
  totals: { lines: number; quantity: number; value: number };
  actions: AdjustmentAction[];
  /** Porque é que o utilizador não pode aprovar (null = pode, ou o ajuste não está por aprovar). */
  approvalBlockedReason: string | null;
  /** Rascunho: será aplicado de imediato ao submeter (valor abaixo do limite da UN). */
  willAutoApprove: boolean;
  /** A2 — linhas de saída que já não têm stock disponível. */
  shortfalls: { productId: string; lotNumber?: string; requested: number; available: number }[];
};

/** UC-S09 — Registar Ajustes e Quebras. */
@Injectable()
export class AdjustmentUseCases {
  constructor(
    @Inject(ADJUSTMENT_REPOSITORY) private readonly repo: IAdjustmentRepository,
    @Inject(STOCK_POINT_SCOPE) private readonly scope: IStockPointScope,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
    @Inject(NOTIFIER) private readonly notifier: INotifier,
  ) {}

  private async log(actor: AuthContext, action: string, id: string, after?: unknown) {
    await this.audit.record({ organizationId: actor.organizationId, userId: actor.userId, action, entityType: 'Adjustment', entityId: id, after });
  }

  /** UC-S09 6/7/A1 — aprovadores (pendente) ou criador (decisão); depois de gravar. */
  private async notify(actor: AuthContext, a: AdjustmentState, number: string | null, type: NotificationType, recipients: RecipientSpec, title: string, body: string) {
    const [point] = await this.repo.points(a.organizationId, [a.stockPointId]).catch(() => []);
    await this.notifier.notify({
      organizationId: a.organizationId,
      actorId: actor.userId,
      type,
      recipients,
      title,
      body,
      link: `/ajustes/${a.id}`,
      entity: { type: 'Adjustment', id: a.id },
      details: [['Ajuste', number ?? '—'], ['Ponto de stock', point?.name ?? '—'], ['Tipo', a.direction === 'IN' ? 'Entrada' : 'Saída']],
    });
  }

  // ─── Consultas ─────────────────────────────────────────────────────────────

  /** UC-S09 2.1 — pontos de stock ativos acessíveis (editor e filtros). */
  async points(actor: AuthContext): Promise<AdjustmentPoint[]> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const ids = await this.scope.resolve(actor);
    return ids.length ? this.repo.points(organizationId, ids) : [];
  }

  /** UC-S09 3–4 — pesquisa de produtos com stock disponível e lotes no ponto. */
  async products(actor: AuthContext, q: AdjustmentProductsQueryDto): Promise<CandidateView[]> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const accessible = new Set(await this.scope.resolve(actor));
    if (!accessible.has(q.stockPointId)) throw new AccessDeniedError('Não tem acesso a este ponto de stock');
    let productIds = q.productIds;
    if (q.lotIds?.length) {
      // A3 — abate de lotes: os lotes têm de pertencer ao ponto indicado.
      const lots = (await this.repo.lotsByIds(organizationId, q.lotIds)).filter((l) => l.stockPointId === q.stockPointId);
      productIds = [...new Set([...(productIds ?? []), ...lots.map((l) => l.productId)])];
      if (!productIds.length) return [];
    }
    if (!q.search && !productIds?.length) return [];
    const rows = await this.repo.productCandidates({ organizationId, stockPointId: q.stockPointId, search: q.search, productIds });
    const t = today();
    return rows.map((r) => ({
      ...r,
      available: Math.max(r3(r.stock.quantity - r.stock.reserved), 0),
      lots: r.lots.map((l) => ({ ...l, expired: dayOf(l.expiryDate) < t })),
    }));
  }

  async list(actor: AuthContext, q: ListAdjustmentsQueryDto): Promise<AdjustmentListResult> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const contextIds = await this.scope.resolve(actor, { businessUnitId: q.businessUnitId, stockPointId: q.stockPointId });
    const scopeIds = q.pointId ? contextIds.filter((id) => id === q.pointId) : contextIds;
    const filter = {
      organizationId,
      scopeIds,
      search: q.search?.trim() || undefined,
      direction: q.direction,
      reason: q.reason,
      from: q.from ? new Date(q.from) : undefined,
      to: q.to ? new Date(q.to) : undefined,
      page: q.page,
      pageSize: q.pageSize,
    };
    const now = new Date();
    const [list, counts, kpis] = await Promise.all([
      this.repo.list({ ...filter, statuses: ADJUSTMENT_TABS[q.tab ?? 'ALL'] }),
      this.repo.statusCounts(filter),
      this.repo.kpis(organizationId, contextIds, new Date(now.getFullYear(), now.getMonth(), 1)),
    ]);
    const tabs = Object.fromEntries(
      (Object.keys(ADJUSTMENT_TABS) as AdjustmentTab[]).map((t) => [t, ADJUSTMENT_TABS[t].reduce((s, st) => s + (counts[st] ?? 0), 0)]),
    ) as Record<AdjustmentTab, number>;
    const items = list.items.map((r) => ({ ...r, actions: adjustmentActions(actor, r, true) }));
    return { ...paginate(items, list.total, q), tabs, kpis };
  }

  private async load(actor: AuthContext, id: string): Promise<AdjustmentState> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const accessible = new Set(await this.scope.resolve(actor));
    const adjustment = await this.repo.find(organizationId, id);
    if (!adjustment || !accessible.has(adjustment.stockPointId)) throw new EntityNotFoundError('Ajuste', id);
    return adjustment;
  }

  private assertAction(actor: AuthContext, a: AdjustmentState, action: AdjustmentAction): void {
    if (adjustmentActions(actor, a, true).includes(action)) return;
    throw new AccessDeniedError(actionDeniedMessage(actor, a, action));
  }

  async get(actor: AuthContext, id: string): Promise<AdjustmentDetail> {
    const state = await this.load(actor, id);
    const data = (await this.repo.detail(state.organizationId, id))!;
    const a = data.adjustment;
    const productIds = a.lines.map((l) => l.productId);
    const open = a.status === 'DRAFT' || a.status === 'SUBMITTED';
    const [products, stock, lots] = await Promise.all([
      this.repo.products(a.organizationId, productIds),
      open ? this.repo.stock(a.stockPointId, productIds) : Promise.resolve(null),
      open ? this.repo.pointLots(a.stockPointId, productIds) : Promise.resolve([]),
    ]);
    const byId = new Map(products.map((p) => [p.id, p]));
    const lotQty = new Map(lots.map((l) => [lotKey(l.productId, l.lotNumber), l.quantity]));
    const t = today();
    let quantity = 0;
    const lines = a.lines.map((l) => {
      quantity += l.quantity;
      const s = stock?.get(l.productId);
      return {
        ...l,
        product: byId.get(l.productId)!,
        value: lineValue(l.quantity, l.unitCost),
        stock: s
          ? {
              quantity: s.quantity,
              reserved: s.reserved,
              available: Math.max(r3(s.quantity - s.reserved), 0),
              lotQuantity: l.lotNumber ? (lotQty.get(lotKey(l.productId, l.lotNumber)) ?? 0) : null,
            }
          : null,
        expired: !!l.expiryDate && dayOf(l.expiryDate) < t,
      };
    });
    const shortfalls = stock && a.direction === 'OUT' ? outShortfalls(a.stockPointId, a.lines, stock, lotQty) : [];
    const total = open ? adjustmentTotal(lines) : a.totalValue;
    return {
      ...data,
      adjustment: { ...a, lines },
      totals: { lines: lines.length, quantity: r3(quantity), value: total },
      actions: adjustmentActions(actor, a, true),
      approvalBlockedReason: a.status === 'SUBMITTED' ? approvalBlocker(actor, a, true) : null,
      willAutoApprove: a.status === 'DRAFT' && isAutoApproved(total, data.point.autoApproveLimit),
      shortfalls: shortfalls.map(({ productId, lotNumber, requested, available }) => ({ productId, lotNumber, requested, available })),
    };
  }

  // ─── Comandos ──────────────────────────────────────────────────────────────

  /** UC-S09 1–4 — criar/editar rascunho (e, opcionalmente, submeter de seguida). */
  async save(actor: AuthContext, dto: SaveAdjustmentDto, id?: string): Promise<{ id: string; status: AdjustmentStatus; number?: string }> {
    const organizationId = AccessPolicy.organizationOf(actor);
    if (!canCreateAdjustments(actor)) throw new AccessDeniedError('Não tem permissão para registar ajustes');
    const accessible = new Set(await this.scope.resolve(actor));
    let current: AdjustmentState | null = null;
    if (id) {
      current = await this.load(actor, id);
      this.assertAction(actor, current, 'EDIT');
    }
    const [point] = accessible.has(dto.stockPointId) ? await this.repo.points(organizationId, [dto.stockPointId]) : [];
    if (!point) throw new EntityNotFoundError('Ponto de Stock', dto.stockPointId);
    if (!point.active) throw new InvalidDataError(`O ponto "${point.name}" está inativo`);

    const reasonDescription = dto.reasonDescription?.trim() || null;
    if (dto.reason === 'OTHER' && !reasonDescription) {
      throw new InvalidDataError('Descreva o motivo quando escolhe "Outro"', 'REASON_DESCRIPTION_REQUIRED');
    }
    const lines = await this.buildLines(
      organizationId,
      point,
      dto.direction,
      dto.lines.map((l) => ({
        productId: l.productId,
        quantity: l.quantity,
        lotNumber: l.lotNumber ?? null,
        expiryDate: l.expiryDate ? new Date(l.expiryDate) : null,
        notes: l.notes?.trim() || null,
      })),
    );
    // Submeter de seguida: valida o disponível antes de guardar (evita rascunhos duplicados).
    if (dto.submit) await this.assertAvailable(point.id, dto.direction, lines);

    const header: AdjustmentHeaderData = {
      stockPointId: point.id,
      businessUnitId: point.businessUnitId,
      direction: dto.direction,
      reason: dto.reason,
      reasonDescription,
      notes: dto.notes?.trim() || null,
    };
    const totalValue = adjustmentTotal(lines);
    let savedId: string;
    if (current) {
      await this.repo.update(organizationId, current.id, actor.userId, header, lines, totalValue);
      savedId = current.id;
    } else {
      savedId = await this.repo.create(organizationId, actor.userId, header, lines, totalValue);
    }
    await this.log(actor, current ? 'ADJUSTMENT_UPDATED' : 'ADJUSTMENT_CREATED', savedId, {
      stockPointId: point.id,
      direction: header.direction,
      reason: header.reason,
      lines: lines.length,
      totalValue,
    });
    if (!dto.submit) return { id: savedId, status: 'DRAFT' };
    return { id: savedId, ...(await this.submit(actor, savedId)) };
  }

  /** UC-S09 5–6 — submeter: numeração AJS, valor total e auto-aprovação abaixo do limite da UN. */
  async submit(actor: AuthContext, id: string): Promise<{ status: AdjustmentStatus; number: string }> {
    const a = await this.load(actor, id);
    this.assertAction(actor, a, 'SUBMIT');
    const [point] = await this.repo.points(a.organizationId, [a.stockPointId]);
    if (!point?.active) throw new InvalidDataError(`O ponto "${point?.name ?? ''}" está inativo`);
    if (!a.lines.length) throw new InvalidDataError('Adicione pelo menos um produto');
    if (a.reason === 'OTHER' && !a.reasonDescription) throw new InvalidDataError('Descreva o motivo quando escolhe "Outro"', 'REASON_DESCRIPTION_REQUIRED');
    // Revalida lotes e atualiza o custo unitário com o preço de custo atual.
    const rebuilt = await this.buildLines(a.organizationId, point, a.direction, a.lines);
    await this.assertAvailable(point.id, a.direction, rebuilt);
    const unitCosts = a.lines.map((l, i) => ({ lineId: l.id, unitCost: rebuilt[i]!.unitCost }));
    const totalValue = adjustmentTotal(rebuilt);
    const autoApprove = isAutoApproved(totalValue, point.autoApproveLimit);
    const result = await this.repo.submit({ adjustment: { ...a, lines: a.lines.map((l, i) => ({ ...l, ...rebuilt[i]! })) }, point, actorId: actor.userId, unitCosts, totalValue, autoApprove });
    await this.log(actor, 'ADJUSTMENT_SUBMITTED', id, { number: result.number, totalValue, autoApproveLimit: point.autoApproveLimit });
    if (autoApprove) await this.log(actor, 'ADJUSTMENT_AUTO_APPROVED', id, { number: result.number, totalValue });
    else {
      await this.notify(actor, a, result.number, 'ADJUSTMENT_PENDING_APPROVAL',
        { stockPoints: { ids: [a.stockPointId], roles: ['SUPER_ADMIN', 'BU_ADMIN'], permissions: ['APPROVE_ADJUSTMENTS'] } },
        `Ajuste ${result.number} a aguardar aprovação`,
        `${actor.name} submeteu o ajuste ${result.number} (${point.name}) com o valor de ${totalValue.toFixed(2)}, acima do limite de auto-aprovação da UN.`);
    }
    return result;
  }

  /** UC-S09 7 / A2 — aprovar: revalida o disponível e aplica os movimentos numa transação. */
  async approve(actor: AuthContext, id: string): Promise<{ status: AdjustmentStatus }> {
    const a = await this.load(actor, id);
    this.assertAction(actor, a, 'APPROVE');
    await this.repo.approve(a, actor.userId);
    await this.log(actor, 'ADJUSTMENT_APPROVED', id, { number: a.number, totalValue: a.totalValue });
    await this.notify(actor, a, a.number, 'ADJUSTMENT_APPROVED', { userIds: [a.createdById] }, `Ajuste ${a.number} aprovado`, `O ajuste ${a.number} foi aprovado por ${actor.name} e os movimentos de stock foram gerados.`);
    return { status: 'APPROVED' };
  }

  /** UC-S09 A1 — rejeitar com motivo; nenhum movimento é gerado. */
  async reject(actor: AuthContext, id: string, reason: string): Promise<void> {
    const a = await this.load(actor, id);
    this.assertAction(actor, a, 'REJECT');
    await this.repo.reject(a.organizationId, id, actor.userId, reason.trim());
    await this.log(actor, 'ADJUSTMENT_REJECTED', id, { number: a.number, reason });
    await this.notify(actor, a, a.number, 'ADJUSTMENT_REJECTED', { userIds: [a.createdById] }, `Ajuste ${a.number} rejeitado`, `O ajuste ${a.number} foi rejeitado por ${actor.name}. Motivo: ${reason.trim()}`);
  }

  async cancel(actor: AuthContext, id: string, reason: string): Promise<void> {
    const a = await this.load(actor, id);
    this.assertAction(actor, a, 'CANCEL');
    await this.repo.cancel(a.organizationId, id, a.status, actor.userId, reason.trim());
    await this.log(actor, 'ADJUSTMENT_CANCELLED', id, { number: a.number, from: a.status, reason });
  }

  async delete(actor: AuthContext, id: string): Promise<void> {
    const a = await this.load(actor, id);
    this.assertAction(actor, a, 'DELETE');
    await this.repo.deleteDraft(a.organizationId, id);
    await this.log(actor, 'ADJUSTMENT_DELETED', id, { stockPointId: a.stockPointId, lines: a.lines.length });
  }

  // ─── Regras de linhas ──────────────────────────────────────────────────────

  /** UC-S09 3 — produto, lote (regras de validade), quantidade e custo unitário automático. */
  private async buildLines(
    organizationId: string,
    point: AdjustmentPoint,
    direction: AdjustmentDirection,
    inputs: { productId: string; quantity: number; lotNumber: string | null; expiryDate: Date | null; notes: string | null }[],
  ): Promise<AdjustmentLineData[]> {
    const productIds = [...new Set(inputs.map((l) => l.productId))];
    const [products, lots] = await Promise.all([this.repo.products(organizationId, productIds), this.repo.pointLots(point.id, productIds)]);
    const byId = new Map(products.map((p) => [p.id, p]));
    const lotByKey = new Map(lots.map((l) => [lotKey(l.productId, l.lotNumber), l]));
    const seen = new Set<string>();
    return inputs.map((input) => {
      const p = byId.get(input.productId);
      if (!p) throw new EntityNotFoundError('Produto', input.productId);
      if (direction === 'IN' && !p.active) throw new InvalidDataError(`O produto "${p.name}" está inativo`, 'PRODUCT_INACTIVE');
      const quantity = r3(input.quantity);
      if (!(quantity > 0)) throw new InvalidDataError(`"${p.name}": a quantidade tem de ser maior que zero`);
      const requestedLot = input.lotNumber?.trim() || null;
      const existing = requestedLot ? (lotByKey.get(lotKey(p.id, requestedLot)) ?? null) : null;
      const lot = resolveLineLot(direction, p, input, existing);
      if (!lot.ok) throw new InvalidDataError(lot.message, lot.code);
      const k = lotKey(p.id, lot.lotNumber ?? '');
      if (seen.has(k)) throw new InvalidDataError(`Produto "${p.name}" repetido${lot.lotNumber ? ` com o lote ${lot.lotNumber}` : ''}`);
      seen.add(k);
      return { productId: p.id, lotNumber: lot.lotNumber, expiryDate: lot.expiryDate, quantity, unitCost: p.costPrice, notes: input.notes };
    });
  }

  /** UC-S09 4 — bloqueia saídas acima do disponível (verificação prévia; a definitiva é feita na transação). */
  private async assertAvailable(stockPointId: string, direction: AdjustmentDirection, lines: AdjustmentLineData[]): Promise<void> {
    if (direction !== 'OUT') return;
    const productIds = [...new Set(lines.map((l) => l.productId))];
    const [stock, lots] = await Promise.all([this.repo.stock(stockPointId, productIds), this.repo.pointLots(stockPointId, productIds)]);
    const shortfalls = outShortfalls(stockPointId, lines, stock, new Map(lots.map((l) => [lotKey(l.productId, l.lotNumber), l.quantity])));
    if (shortfalls.length) throw new InsufficientStockError(shortfalls);
  }
}
