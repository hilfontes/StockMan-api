import { Inject, Injectable } from '@nestjs/common';
import { Paginated, paginate } from '@/shared/application/dtos/pagination.dto';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { INotifier, NOTIFIER, NotificationType, RecipientSpec } from '@/shared/application/ports/notifier.port';
import { IStockPointScope, STOCK_POINT_SCOPE } from '@/shared/application/ports/stock-point-scope.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { AccessDeniedError, BusinessRuleViolationError, EntityNotFoundError, InvalidDataError } from '@/shared/domain/errors/domain.error';
import { InsufficientStockError, LotUnavailableError } from '@/shared/domain/errors/stock.errors';
import {
  INVENTORY_TABS,
  InventoryAction,
  InventoryAccessState,
  InventoryStatus,
  InventoryTab,
  InventoryType,
  ReconciledLine,
  ReconciliationTotals,
  UncountedPolicy,
  approvalBlockedReason,
  canCount,
  defaultBlockMovements,
  generateLines,
  inventoryActions,
  isInventoryManager,
  missingReasons,
  reconcileLine,
  reconciliationTotals,
  requiresApproval,
  round3,
  seesSystemQty,
  uncountedQty,
} from '../domain/inventory-policy';
import { InventoryOverlapError } from '../domain/inventory.errors';
import {
  IInventoryRepository,
  INVENTORY_REPOSITORY,
  InventoryDetailData,
  InventoryKpis,
  InventoryListRow,
  InventoryPoint,
  InventoryProduct,
  InventoryState,
  UserRef,
} from '../domain/inventory-repository.interface';
import { AddLineDto, ListInventoriesQueryDto, RegularizeDto, SaveCountsDto, SaveInventoryDto } from './inventory.dtos';

export interface InventoryListResult extends Paginated<InventoryListRow> {
  tabs: Record<InventoryTab, number>;
  kpis: InventoryKpis;
}

export interface InventoryLineView {
  id: string;
  lineNo: number;
  product: Pick<InventoryProduct, 'id' | 'sku' | 'name' | 'unitCode' | 'tracksExpiry' | 'categoryName' | 'barcodes'>;
  lotNumber: string | null;
  expiryDate: Date | null;
  /** null na contagem às cegas para quem não é gestor. */
  systemQty: number | null;
  countedQty: number | null;
  countedBy: UserRef | null;
  countedAt: Date | null;
  recount: boolean;
  recountNo: number;
  unexpected: boolean;
  unitCost: number | null;
  reason: string | null;
  adjustedQty: number | null;
  diffQty: number | null;
  diffValue: number | null;
  diffPct: number | null;
  flagged: boolean;
  editable: boolean;
}

export type InventoryDetail = Omit<InventoryDetailData, 'inventory' | 'lineUsers'> & {
  inventory: Omit<InventoryDetailData['inventory'], 'lines'>;
  lines: InventoryLineView[];
  totals: {
    lines: number;
    counted: number;
    uncounted: number;
    recount: number;
    reconciliation: ReconciliationTotals | null;
  };
  systemVisible: boolean;
  recountMode: boolean;
  /** Passo 10 — a regularização ficará pendente de aprovação do Admin da UN. */
  requiresApproval: boolean;
  /** Regra 3 / perfil — motivo pelo qual o utilizador não pode aprovar (A2). */
  approvalBlockedReason: string | null;
  actions: InventoryAction[];
};

const ACTION_DENIED: Partial<Record<InventoryAction, string>> = {
  COUNT: 'Não está atribuído como contador deste inventário',
  ADD_LINE: 'Não está atribuído como contador deste inventário',
};

/** UC-S08 — Realizar Inventário (contagem física e regularização). */
@Injectable()
export class InventoryUseCases {
  constructor(
    @Inject(INVENTORY_REPOSITORY) private readonly repo: IInventoryRepository,
    @Inject(STOCK_POINT_SCOPE) private readonly scope: IStockPointScope,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
    @Inject(NOTIFIER) private readonly notifier: INotifier,
  ) {}

  private async log(actor: AuthContext, action: string, id: string, after?: unknown) {
    await this.audit.record({ organizationId: actor.organizationId, userId: actor.userId, action, entityType: 'Inventory', entityId: id, after });
  }

  /** UC-S08 A2 — aprovação pedida (Admin da UN / Super Admin) e decisão (criador e gestores do ponto). */
  private async notify(actor: AuthContext, inv: InventoryState, pointName: string, type: NotificationType, recipients: RecipientSpec, title: string, body: string) {
    await this.notifier.notify({
      organizationId: inv.organizationId,
      actorId: actor.userId,
      type,
      recipients,
      title,
      body,
      link: `/inventario/${inv.id}`,
      entity: { type: 'Inventory', id: inv.id },
      details: [['Inventário', inv.number ?? '—'], ['Ponto de stock', pointName]],
    });
  }

  // ─── Consultas ──────────────────────────────────────────────────────────────

  async list(actor: AuthContext, q: ListInventoriesQueryDto): Promise<InventoryListResult> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const scopeIds = await this.scope.resolve(actor, { businessUnitId: q.businessUnitId, stockPointId: q.stockPointId });
    const filter = {
      organizationId,
      scopeIds,
      type: q.type,
      search: q.search?.trim() || undefined,
      from: q.from ? new Date(q.from) : undefined,
      to: q.to ? new Date(new Date(q.to).getTime() + 86_400_000) : undefined,
      page: q.page,
      pageSize: q.pageSize,
    };
    const now = new Date();
    const [list, counts, kpis] = await Promise.all([
      this.repo.list({ ...filter, statuses: INVENTORY_TABS[q.tab ?? 'ALL'] }),
      this.repo.statusCounts(filter),
      this.repo.kpis(organizationId, scopeIds, new Date(now.getFullYear(), now.getMonth(), 1)),
    ]);
    const tabs = Object.fromEntries(
      (Object.keys(INVENTORY_TABS) as InventoryTab[]).map((t) => [t, INVENTORY_TABS[t].reduce((s, st) => s + (counts[st] ?? 0), 0)]),
    ) as Record<InventoryTab, number>;
    return { ...paginate(list.items, list.total, q), tabs, kpis };
  }

  /** 2.6 — utilizadores da Organização com acesso ao ponto e perfil operacional. */
  async counters(actor: AuthContext, stockPointId: string) {
    const point = await this.accessiblePoint(actor, stockPointId);
    return this.repo.eligibleCounters(point.organizationId, point);
  }

  /** Dados de produtos para pré-preencher a seleção por lista (?produtos=). */
  async products(actor: AuthContext, ids: string[]) {
    const organizationId = AccessPolicy.organizationOf(actor);
    const rows = await this.repo.products(organizationId, ids);
    return rows
      .filter((p) => p.active)
      .map(({ id, sku, name, unitCode, tracksExpiry, costPrice }) => ({ id, sku, name, unitCode, tracksExpiry, costPrice }));
  }

  private async accessiblePoint(actor: AuthContext, stockPointId: string): Promise<InventoryPoint & { organizationId: string }> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const accessible = new Set(await this.scope.resolve(actor));
    const point = await this.repo.point(organizationId, stockPointId);
    if (!point || !accessible.has(point.id)) throw new EntityNotFoundError('Ponto de Stock', stockPointId);
    return { ...point, organizationId };
  }

  private async load(actor: AuthContext, id: string): Promise<InventoryState> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const accessible = new Set(await this.scope.resolve(actor));
    const inv = await this.repo.find(organizationId, id);
    if (!inv || !accessible.has(inv.stockPointId)) throw new EntityNotFoundError('Inventário', id);
    return inv;
  }

  private accessState(inv: InventoryState): InventoryAccessState {
    return {
      status: inv.status,
      businessUnitId: inv.businessUnitId,
      counterIds: inv.counterIds,
      countedByIds: [...new Set(inv.lines.map((l) => l.countedById).filter((x): x is string => !!x))],
    };
  }

  private assertAction(actor: AuthContext, inv: InventoryState, action: InventoryAction): void {
    const state = this.accessState(inv);
    if (inventoryActions(actor, state, true).includes(action)) return;
    if (inv.status === 'PENDING_APPROVAL' && (action === 'APPROVE' || action === 'RETURN')) {
      throw new AccessDeniedError(approvalBlockedReason(actor, state) ?? 'Operação não permitida');
    }
    if (inv.status === 'COUNTING' && ACTION_DENIED[action] && !canCount(actor, inv.counterIds) && actor.role === 'WAREHOUSE_OPERATOR') {
      throw new AccessDeniedError(ACTION_DENIED[action]);
    }
    throw new AccessDeniedError('Operação não permitida no estado atual do inventário ou para o seu perfil');
  }

  async get(actor: AuthContext, id: string): Promise<InventoryDetail> {
    const state = await this.load(actor, id);
    const organizationId = AccessPolicy.organizationOf(actor);
    const data = (await this.repo.detail(organizationId, id))!;
    const inv = data.inventory;
    const products = new Map((await this.repo.products(organizationId, inv.lines.map((l) => l.productId))).map((p) => [p.id, p]));
    const visible = seesSystemQty(actor, inv);
    const recountMode = inv.status === 'COUNTING' && inv.lines.some((l) => l.recount);
    const actions = inventoryActions(actor, this.accessState(state), true);
    const counting = actions.includes('COUNT');
    const tolerance = data.point.tolerancePct;

    const reconciled: ReconciledLine[] = [];
    const lines: InventoryLineView[] = inv.lines.map((l) => {
      const p = products.get(l.productId)!;
      const rec =
        visible && l.systemQty !== null && l.countedQty !== null
          ? reconcileLine({ systemQty: l.systemQty, countedQty: l.countedQty, unitCost: l.unitCost ?? 0 }, tolerance)
          : null;
      if (rec) reconciled.push(rec);
      return {
        id: l.id,
        lineNo: l.lineNo,
        product: { id: p.id, sku: p.sku, name: p.name, unitCode: p.unitCode, tracksExpiry: p.tracksExpiry, categoryName: p.categoryName, barcodes: p.barcodes },
        lotNumber: l.lotNumber,
        expiryDate: l.expiryDate,
        systemQty: visible ? l.systemQty : null,
        // Às cegas, uma linha preenchida pela opção A1 (sem contador) revelaria a quantidade do sistema.
        countedQty: visible || l.countedById ? l.countedQty : null,
        countedBy: l.countedById ? (data.lineUsers[l.countedById] ?? null) : null,
        countedAt: l.countedAt,
        recount: l.recount,
        recountNo: l.recountNo,
        unexpected: l.unexpected,
        unitCost: l.unitCost,
        reason: l.reason,
        adjustedQty: l.adjustedQty,
        diffQty: rec?.diffQty ?? null,
        diffValue: rec?.diffValue ?? null,
        diffPct: rec?.diffPct ?? null,
        flagged: rec?.flagged ?? false,
        editable: counting && (!recountMode || l.recount),
      };
    });
    const totalsRec = visible && inv.status !== 'DRAFT' ? reconciliationTotals(reconciled) : null;
    const { lines: _lines, ...header } = inv;
    void _lines;
    return {
      inventory: header,
      point: data.point,
      counters: data.counters,
      categories: data.categories,
      events: data.events,
      lines,
      totals: {
        lines: lines.length,
        counted: inv.lines.filter((l) => l.countedQty !== null).length,
        uncounted: inv.lines.filter((l) => l.countedQty === null).length,
        recount: lines.filter((l) => l.recount).length,
        reconciliation: totalsRec,
      },
      systemVisible: visible,
      recountMode,
      requiresApproval: inv.status === 'REVIEW' && !!totalsRec && requiresApproval(totalsRec.absValue, data.point.approvalLimit),
      approvalBlockedReason: inv.status === 'PENDING_APPROVAL' ? approvalBlockedReason(actor, this.accessState(state)) : null,
      actions,
    };
  }

  // ─── Rascunho (passos 1–3) ──────────────────────────────────────────────────

  async save(actor: AuthContext, dto: SaveInventoryDto, id?: string): Promise<{ id: string; number: string | null; lines: number }> {
    const organizationId = AccessPolicy.organizationOf(actor);
    if (!isInventoryManager(actor)) throw new AccessDeniedError('Só o Gestor de Stock ou o Administrador da UN podem abrir inventários');
    let current: InventoryState | null = null;
    if (id) {
      current = await this.load(actor, id);
      this.assertAction(actor, current, 'EDIT');
    }
    const point = await this.accessiblePoint(actor, dto.stockPointId);
    // Regra 2 — ponto inativo não pode ser inventariado.
    if (!point.active) throw new InvalidDataError(`O ponto "${point.name}" está inativo e não pode ser inventariado`, 'STOCK_POINT_INACTIVE');

    const counterIds = [...new Set(dto.counterIds ?? [])];
    if (counterIds.length) {
      const eligible = new Set((await this.repo.eligibleCounters(organizationId, point)).map((u) => u.id));
      if (counterIds.some((c) => !eligible.has(c))) {
        throw new InvalidDataError('Os contadores têm de ser utilizadores ativos com acesso ao ponto de stock', 'INVALID_COUNTERS');
      }
    }

    const type: InventoryType = dto.type;
    let categoryIds: string[] = [];
    let productIds: string[];
    switch (type) {
      case 'TOTAL':
        productIds = await this.repo.pointProductIds(organizationId, point.id);
        break;
      case 'CATEGORY': {
        categoryIds = [...new Set(dto.categoryIds ?? [])];
        if (!categoryIds.length) throw new InvalidDataError('Escolha pelo menos uma categoria', 'CATEGORIES_REQUIRED');
        const tree = await this.repo.categoryTree(organizationId, categoryIds);
        if (tree.length === 0) throw new EntityNotFoundError('Categoria', categoryIds[0]!);
        productIds = await this.repo.pointProductIds(organizationId, point.id, tree);
        break;
      }
      case 'LIST': {
        const ids = [...new Set(dto.productIds ?? [])];
        if (!ids.length) throw new InvalidDataError('Adicione pelo menos um produto à lista', 'PRODUCTS_REQUIRED');
        const found = new Map((await this.repo.products(organizationId, ids)).map((p) => [p.id, p]));
        for (const pid of ids) {
          const p = found.get(pid);
          if (!p) throw new EntityNotFoundError('Produto', pid);
          if (!p.active) throw new InvalidDataError(`O produto "${p.name}" está inativo`, 'PRODUCT_INACTIVE');
        }
        productIds = ids;
        break;
      }
      case 'CYCLIC': {
        if (!dto.cyclicCount) throw new InvalidDataError('Indique o número de produtos a contar', 'CYCLIC_COUNT_REQUIRED');
        // Regra 1 — o cíclico ignora os produtos já incluídos noutro inventário aberto do ponto.
        const all = await this.repo.pointProductIds(organizationId, point.id);
        const busy = await this.repo.openConflicts(organizationId, point.id, all, current?.id);
        productIds = await this.repo.cyclicProductIds(organizationId, point.id, dto.cyclicCount, [...new Set(busy.map((c) => c.productId))]);
        if (!productIds.length && busy.length) throw new InventoryOverlapError(busy);
        break;
      }
    }
    if (!productIds.length) {
      throw new InvalidDataError('Não há produtos a contar com os critérios escolhidos neste ponto de stock', 'NO_PRODUCTS');
    }
    const conflicts = await this.repo.openConflicts(organizationId, point.id, productIds, current?.id);
    if (conflicts.length) throw new InventoryOverlapError(conflicts);

    const products = (await this.repo.products(organizationId, productIds)).sort(
      (a, b) => a.categoryName.localeCompare(b.categoryName, 'pt') || a.name.localeCompare(b.name, 'pt'),
    );
    const stock = await this.repo.stockAt(organizationId, point.id, productIds);
    const lines = generateLines(products, stock.balances, stock.lots);
    const cmd = {
      organizationId,
      actorId: actor.userId,
      point,
      counterIds,
      lines,
      header: {
        stockPointId: point.id,
        businessUnitId: point.businessUnitId,
        type,
        description: dto.description?.trim() || null,
        plannedDate: dto.plannedDate ? new Date(dto.plannedDate) : null,
        blindCount: dto.blindCount ?? true,
        blockMovements: dto.blockMovements ?? defaultBlockMovements(type),
        categoryIds,
        cyclicCount: type === 'CYCLIC' ? (dto.cyclicCount ?? null) : null,
      },
    };
    if (current) {
      await this.repo.update(current.id, cmd);
      await this.log(actor, 'INVENTORY_UPDATED', current.id, { type, lines: lines.length });
      return { id: current.id, number: current.number, lines: lines.length };
    }
    const created = await this.repo.create(cmd);
    await this.log(actor, 'INVENTORY_CREATED', created.id, { number: created.number, type, stockPointId: point.id, lines: lines.length });
    return { id: created.id, number: created.number, lines: lines.length };
  }

  // ─── Contagem (passos 4–6) ──────────────────────────────────────────────────

  async start(actor: AuthContext, id: string): Promise<{ status: InventoryStatus }> {
    const inv = await this.load(actor, id);
    this.assertAction(actor, inv, 'START');
    const point = (await this.repo.point(inv.organizationId, inv.stockPointId))!;
    if (!point.active) throw new InvalidDataError(`O ponto "${point.name}" está inativo e não pode ser inventariado`, 'STOCK_POINT_INACTIVE');
    if (!inv.lines.length) throw new InvalidDataError('O inventário não tem linhas a contar', 'NO_LINES');
    await this.repo.start(inv, actor.userId);
    await this.log(actor, 'INVENTORY_COUNT_STARTED', id, { lines: inv.lines.length, blockMovements: inv.blockMovements });
    return { status: 'COUNTING' };
  }

  async saveCounts(actor: AuthContext, id: string, dto: SaveCountsDto): Promise<{ saved: number }> {
    const inv = await this.load(actor, id);
    this.assertAction(actor, inv, 'COUNT');
    const recountMode = inv.lines.some((l) => l.recount);
    const byId = new Map(inv.lines.map((l) => [l.id, l]));
    const latest = new Map<string, number | null>();
    for (const c of dto.lines) {
      const line = byId.get(c.lineId);
      if (!line) throw new EntityNotFoundError('Linha de inventário', c.lineId);
      // Passo 8 — durante a recontagem só as linhas marcadas são editáveis.
      if (recountMode && !line.recount) {
        throw new BusinessRuleViolationError('Durante a recontagem só podem ser alteradas as linhas marcadas para recontagem', 'LINE_NOT_IN_RECOUNT');
      }
      latest.set(c.lineId, c.countedQty === null ? null : round3(c.countedQty));
    }
    const changes = [...latest.entries()]
      .filter(([lineId, qty]) => byId.get(lineId)!.countedQty !== qty)
      .map(([lineId, countedQty]) => ({ lineId, countedQty }));
    if (changes.length) {
      await this.repo.saveCounts(inv, actor.userId, changes);
      await this.log(actor, 'INVENTORY_COUNTS_SAVED', id, { lines: changes.length });
    }
    return { saved: changes.length };
  }

  async addLine(actor: AuthContext, id: string, dto: AddLineDto): Promise<{ lineId: string }> {
    const inv = await this.load(actor, id);
    this.assertAction(actor, inv, 'ADD_LINE');
    const [product] = await this.repo.products(inv.organizationId, [dto.productId]);
    if (!product) throw new EntityNotFoundError('Produto', dto.productId);
    if (!product.active) throw new InvalidDataError(`O produto "${product.name}" está inativo`, 'PRODUCT_INACTIVE');
    let lotNumber: string | null = null;
    let expiryDate: Date | null = null;
    if (product.tracksExpiry) {
      lotNumber = dto.lotNumber?.trim() || null;
      expiryDate = dto.expiryDate ? new Date(dto.expiryDate) : null;
      if (!lotNumber || !expiryDate) throw new InvalidDataError(`"${product.name}" controla validade: indique lote e validade`, 'LOT_REQUIRED');
    }
    const duplicate = inv.lines.find((l) => l.productId === product.id && (l.lotNumber ?? '') === (lotNumber ?? ''));
    if (duplicate) {
      throw new InvalidDataError(
        `"${product.name}"${lotNumber ? ` (lote ${lotNumber})` : ''} já está na lista (linha ${duplicate.lineNo}): registe a quantidade nessa linha`,
        'LINE_DUPLICATE',
      );
    }
    const lineId = await this.repo.addLine({
      inventory: inv,
      actorId: actor.userId,
      product,
      lotNumber,
      expiryDate,
      countedQty: dto.countedQty === undefined ? null : round3(dto.countedQty),
      recount: inv.lines.some((l) => l.recount),
    });
    await this.log(actor, 'INVENTORY_LINE_ADDED', id, { productId: product.id, lotNumber });
    return { lineId };
  }

  async closeCount(actor: AuthContext, id: string, policy: UncountedPolicy = 'KEEP_SYSTEM'): Promise<{ status: InventoryStatus; uncounted: number }> {
    const inv = await this.load(actor, id);
    this.assertAction(actor, inv, 'CLOSE_COUNT');
    const point = (await this.repo.point(inv.organizationId, inv.stockPointId))!;
    // A1 — linhas não contadas.
    const fills = inv.lines.filter((l) => l.countedQty === null).map((l) => ({ lineId: l.id, countedQty: uncountedQty(policy, l.systemQty ?? 0) }));
    const filled = new Map(fills.map((f) => [f.lineId, f.countedQty]));
    const totals = reconciliationTotals(
      inv.lines.map((l) =>
        reconcileLine({ systemQty: l.systemQty ?? 0, countedQty: l.countedQty ?? filled.get(l.id) ?? 0, unitCost: l.unitCost ?? 0 }, point.tolerancePct),
      ),
    );
    await this.repo.closeCount(inv, actor.userId, policy, fills, totals.absValue);
    await this.log(actor, 'INVENTORY_COUNT_CLOSED', id, { uncountedPolicy: policy, uncounted: fills.length, differenceValue: totals.absValue });
    return { status: 'REVIEW', uncounted: fills.length };
  }

  // ─── Revisão e regularização (passos 7–11, A2) ──────────────────────────────

  async recount(actor: AuthContext, id: string, lineIds: string[]): Promise<{ status: InventoryStatus; lines: number }> {
    const inv = await this.load(actor, id);
    this.assertAction(actor, inv, 'RECOUNT');
    const known = new Set(inv.lines.map((l) => l.id));
    const ids = [...new Set(lineIds)];
    const unknown = ids.find((l) => !known.has(l));
    if (unknown) throw new EntityNotFoundError('Linha de inventário', unknown);
    await this.repo.requestRecount(inv, actor.userId, ids);
    await this.log(actor, 'INVENTORY_RECOUNT_REQUESTED', id, { lines: ids.length });
    return { status: 'COUNTING', lines: ids.length };
  }

  /** Apuramento final a partir do estado gravado (todas as linhas têm contagem após concluir). */
  private reconcileForRegularization(inv: InventoryState, point: InventoryPoint, reasons: Map<string, string>) {
    const lines = inv.lines.map((l) => {
      if (l.systemQty === null || l.countedQty === null) {
        throw new BusinessRuleViolationError('Há linhas sem quantidade contada: conclua a contagem antes de regularizar', 'LINES_NOT_COUNTED');
      }
      const rec = reconcileLine({ systemQty: l.systemQty, countedQty: l.countedQty, unitCost: l.unitCost ?? 0 }, point.tolerancePct);
      return { id: l.id, ...rec, reason: reasons.get(l.id) ?? null };
    });
    return { lines, totals: reconciliationTotals(lines) };
  }

  async regularize(actor: AuthContext, id: string, dto: RegularizeDto): Promise<{ status: InventoryStatus; differenceValue: number; movements?: number }> {
    const inv = await this.load(actor, id);
    this.assertAction(actor, inv, 'REGULARIZE');
    const point = (await this.repo.point(inv.organizationId, inv.stockPointId))!;
    const known = new Set(inv.lines.map((l) => l.id));
    const reasons = new Map<string, string>();
    for (const l of inv.lines) if (l.reason?.trim()) reasons.set(l.id, l.reason.trim());
    for (const r of dto.reasons ?? []) {
      if (!known.has(r.lineId)) throw new EntityNotFoundError('Linha de inventário', r.lineId);
      const text = r.reason.trim();
      if (text) reasons.set(r.lineId, text);
      else reasons.delete(r.lineId);
    }
    const { lines, totals } = this.reconcileForRegularization(inv, point, reasons);
    // Passo 9 — motivo obrigatório nas diferenças fora da tolerância.
    const missing = missingReasons(lines);
    if (missing.length) {
      const error = new InvalidDataError(
        `Indique o motivo (mínimo 3 caracteres) nas ${missing.length} linha(s) com diferença fora da tolerância de ${point.tolerancePct}%`,
        'REASON_REQUIRED',
      );
      error.details = { lineIds: missing };
      throw error;
    }
    // Passo 10 / A2 — acima do limite da UN aguarda aprovação.
    if (requiresApproval(totals.absValue, point.approvalLimit)) {
      await this.repo.requestApproval(inv, actor.userId, reasons, totals.absValue);
      await this.log(actor, 'INVENTORY_APPROVAL_REQUESTED', id, { differenceValue: totals.absValue, limit: point.approvalLimit });
      await this.notify(actor, inv, point.name, 'INVENTORY_PENDING_APPROVAL', { businessUnitAdmins: [inv.businessUnitId], superAdmins: true },
        `Inventário ${inv.number ?? ''} a aguardar aprovação`,
        `${actor.name} pediu a aprovação da regularização do inventário ${inv.number ?? ''} (${point.name}): diferenças de ${totals.absValue.toFixed(2)} ${point.currency}, acima do limite da UN.`);
      return { status: 'PENDING_APPROVAL', differenceValue: totals.absValue };
    }
    const result = await this.apply(inv, actor, reasons, totals.absValue, 'REVIEW');
    await this.log(actor, 'INVENTORY_REGULARIZED', id, { differenceValue: totals.absValue, movements: result.movements });
    return { status: 'REGULARIZED', differenceValue: totals.absValue, movements: result.movements };
  }

  async approve(actor: AuthContext, id: string): Promise<{ status: InventoryStatus; differenceValue: number; movements: number }> {
    const inv = await this.load(actor, id);
    this.assertAction(actor, inv, 'APPROVE');
    const point = (await this.repo.point(inv.organizationId, inv.stockPointId))!;
    const reasons = new Map(inv.lines.filter((l) => l.reason).map((l) => [l.id, l.reason!]));
    const { totals } = this.reconcileForRegularization(inv, point, reasons);
    const result = await this.apply(inv, actor, reasons, totals.absValue, 'PENDING_APPROVAL');
    await this.log(actor, 'INVENTORY_APPROVED', id, { differenceValue: totals.absValue, movements: result.movements });
    await this.notify(actor, inv, point.name, 'INVENTORY_REGULARIZED', { userIds: [inv.createdById], stockPoints: { ids: [inv.stockPointId], roles: ['STOCK_MANAGER'] } },
      `Inventário ${inv.number ?? ''} aprovado e regularizado`,
      `${actor.name} aprovou a regularização do inventário ${inv.number ?? ''} (${point.name}); foram gerados ${result.movements} movimento(s) de ajuste.`);
    return { status: 'REGULARIZED', differenceValue: totals.absValue, movements: result.movements };
  }

  /** Passo 11 — aplica os ajustes; traduz a falta de stock (movimentos após o snapshot) numa mensagem clara. */
  private async apply(inv: InventoryState, actor: AuthContext, reasons: Map<string, string>, differenceValue: number, from: 'REVIEW' | 'PENDING_APPROVAL') {
    try {
      return await this.repo.regularize({ inventory: inv, actorId: actor.userId, reasons, differenceValue, from });
    } catch (error) {
      if (error instanceof InsufficientStockError) {
        const products = new Map((await this.repo.products(inv.organizationId, error.shortfalls.map((s) => s.productId))).map((p) => [p.id, p]));
        const names = error.shortfalls.map((s) => `${products.get(s.productId)?.name ?? s.productId} (saída de ${s.requested}, stock atual ${s.available})`);
        throw new InsufficientStockError(
          error.shortfalls,
          `Não é possível regularizar: o stock atual não suporta a saída de ajuste em ${names.join('; ')}. ` +
            'Houve movimentos depois do início da contagem — peça a recontagem destas linhas.',
        );
      }
      if (error instanceof LotUnavailableError) {
        throw new BusinessRuleViolationError(`Não é possível regularizar: ${error.message}. Peça a recontagem da linha do lote.`, 'LOT_UNAVAILABLE');
      }
      throw error;
    }
  }

  async returnToReview(actor: AuthContext, id: string, comment: string): Promise<{ status: InventoryStatus }> {
    const inv = await this.load(actor, id);
    this.assertAction(actor, inv, 'RETURN');
    await this.repo.returnToReview(inv, actor.userId, comment.trim());
    await this.log(actor, 'INVENTORY_RETURNED', id, { comment });
    const point = await this.repo.point(inv.organizationId, inv.stockPointId).catch(() => null);
    await this.notify(actor, inv, point?.name ?? '—', 'INVENTORY_RETURNED', { userIds: [inv.createdById], stockPoints: { ids: [inv.stockPointId], roles: ['STOCK_MANAGER'] } },
      `Inventário ${inv.number ?? ''} devolvido para revisão`,
      `${actor.name} devolveu o inventário ${inv.number ?? ''} para revisão. Comentário: ${comment.trim()}`);
    return { status: 'REVIEW' };
  }

  /** A3 — cancelar com motivo; nenhum movimento é gerado e o stock é desbloqueado. */
  async cancel(actor: AuthContext, id: string, reason: string): Promise<{ status: InventoryStatus }> {
    const inv = await this.load(actor, id);
    this.assertAction(actor, inv, 'CANCEL');
    await this.repo.cancel(inv, actor.userId, reason.trim());
    await this.log(actor, 'INVENTORY_CANCELLED', id, { reason, from: inv.status });
    return { status: 'CANCELLED' };
  }
}
