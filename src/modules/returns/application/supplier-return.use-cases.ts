import { Inject, Injectable } from '@nestjs/common';
import { Paginated, paginate } from '@/shared/application/dtos/pagination.dto';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { INotifier, NOTIFIER, NotificationType, RecipientSpec } from '@/shared/application/ports/notifier.port';
import { IStockPointScope, STOCK_POINT_SCOPE } from '@/shared/application/ports/stock-point-scope.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { AccessDeniedError, BusinessRuleViolationError, EntityNotFoundError, InvalidDataError } from '@/shared/domain/errors/domain.error';
import { InsufficientStockError } from '@/shared/domain/errors/stock.errors';
import {
  CANCELLABLE_RETURN_STATUSES,
  RETURN_STATUS_HINT,
  SUPPLIER_RETURN_TABS,
  StockExcess,
  SupplierReturnAction,
  SupplierReturnStatus,
  SupplierReturnTab,
  actionExistsInStatus,
  exceedingLimits,
  isReturnManager,
  lotKey,
  r3,
  returnTotal,
  returnableQuantity,
  stockExcesses,
  submissionStatus,
  supplierReturnActions,
} from '../domain/return-policy';
import {
  IReturnRepository,
  RETURN_REPOSITORY,
  ReceiptSource,
  ReturnHeaderData,
  ReturnLineData,
  ReturnPoint,
  ReturnProduct,
  StockAtPoint,
  StockLotInfo,
  SupplierReturnDetailData,
  SupplierReturnKpis,
  SupplierReturnListRow,
  SupplierReturnState,
} from '../domain/return-repository.interface';
import { ListSupplierReturnsQueryDto, ResolveReturnDto, ReturnStockQueryDto, SaveSupplierReturnDto } from './return.dtos';

/** Critério "Limite de quantidade": a devolução excede o recebido no documento original. */
export class ReturnExceedsReceivedError extends BusinessRuleViolationError {
  constructor(message: string, items: unknown[]) {
    super(message, 'RETURN_EXCEEDS_RECEIVED');
    this.details = { items };
  }
}

export interface SupplierReturnListResult extends Paginated<SupplierReturnListRow & { actions: SupplierReturnAction[] }> {
  tabs: Record<SupplierReturnTab, number>;
  kpis: SupplierReturnKpis;
}

export interface ReturnLineView {
  id: string;
  lineNo: number;
  productId: string;
  receiptLineId: string | null;
  lotNumber: string | null;
  expiryDate: Date | null;
  quantity: number;
  unitCost: number;
  notes: string | null;
  value: number;
  product: ReturnProduct;
  /** Quantidade recebida na linha da receção original (null sem receção). */
  receivedQty: number | null;
  /** Máximo que esta devolução pode ter nesta linha (recebido − devolvido noutras devoluções). */
  returnableQty: number | null;
  /** Stock atual no ponto (disponível e do lote). */
  stock: { available: number; lotQuantity: number | null };
}

export type SupplierReturnDetail = Omit<SupplierReturnDetailData, 'ret'> & {
  ret: Omit<SupplierReturnDetailData['ret'], 'lines'> & { lines: ReturnLineView[] };
  totals: { lines: number; quantity: number; value: number };
  approvalLimit: number;
  requiresApproval: boolean;
  stockIssues: StockExcess[];
  actions: SupplierReturnAction[];
};

export interface ReceiptReturnSource {
  receipt: { id: string; number: string | null; supplierId: string; stockPointId: string; documentType: string | null; documentNumber: string | null; receivedDate: Date | null };
  lines: {
    receiptLineId: string;
    lineNo: number;
    product: ReturnProduct;
    lotNumber: string | null;
    expiryDate: Date | null;
    unitCost: number;
    receivedQty: number;
    returnedQty: number;
    returnableQty: number;
    stock: { available: number; lotQuantity: number | null };
  }[];
}

export interface ReturnStockOption {
  product: ReturnProduct;
  available: number;
  quantity: number;
  reserved: number;
  lots: StockLotInfo[];
}

export interface ReturnStockResult {
  point: { id: string; name: string; businessUnitName: string; currency: string; approvalLimit: number };
  products: ReturnStockOption[];
}

/** UC-T10 — Devolução a Fornecedor. */
@Injectable()
export class SupplierReturnUseCases {
  constructor(
    @Inject(RETURN_REPOSITORY) private readonly repo: IReturnRepository,
    @Inject(STOCK_POINT_SCOPE) private readonly scope: IStockPointScope,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
    @Inject(NOTIFIER) private readonly notifier: INotifier,
  ) {}

  private async log(actor: AuthContext, action: string, id: string, after?: unknown) {
    await this.audit.record({ organizationId: actor.organizationId, userId: actor.userId, action, entityType: 'SupplierReturn', entityId: id, after });
  }

  /** UC-T10 5 — aprovação acima do limite (Admin da UN / Super Admin) e decisão (criador). */
  private async notify(actor: AuthContext, ret: SupplierReturnState, number: string | null, type: NotificationType, recipients: RecipientSpec, title: string, body: string) {
    const point = await this.repo.point(ret.organizationId, ret.stockPointId).catch(() => null);
    await this.notifier.notify({
      organizationId: ret.organizationId,
      actorId: actor.userId,
      type,
      recipients,
      title,
      body,
      link: `/devolucoes/${ret.id}`,
      entity: { type: 'SupplierReturn', id: ret.id },
      details: [['Devolução', number ?? '—'], ['Ponto de stock', point?.name ?? '—']],
    });
  }

  // ─── Consulta ──────────────────────────────────────────────────────────────

  async list(actor: AuthContext, q: ListSupplierReturnsQueryDto): Promise<SupplierReturnListResult> {
    const organizationId = AccessPolicy.organizationOf(actor);
    let scopeIds = await this.scope.resolve(actor, { businessUnitId: q.businessUnitId, stockPointId: q.stockPointId });
    if (q.pointId) scopeIds = scopeIds.includes(q.pointId) ? [q.pointId] : [];
    const filter = {
      organizationId,
      scopeIds,
      search: q.search?.trim() || undefined,
      supplierId: q.supplierId,
      reason: q.reason,
      from: q.from ? new Date(q.from) : undefined,
      to: q.to ? new Date(new Date(q.to).getTime() + 86_400_000) : undefined,
      page: q.page,
      pageSize: q.pageSize,
    };
    const accessible = new Set(await this.scope.resolve(actor));
    const [list, counts, extra] = await Promise.all([
      this.repo.list({ ...filter, statuses: SUPPLIER_RETURN_TABS[q.tab ?? 'ALL'] }),
      this.repo.statusCounts(filter),
      this.repo.kpis(filter),
    ]);
    const tabs = Object.fromEntries(
      (Object.keys(SUPPLIER_RETURN_TABS) as SupplierReturnTab[]).map((t) => [t, SUPPLIER_RETURN_TABS[t].reduce((s, st) => s + (counts[st] ?? 0), 0)]),
    ) as Record<SupplierReturnTab, number>;
    const items = list.items.map((r) => ({ ...r, actions: supplierReturnActions(actor, r, accessible.has(r.stockPoint.id)) }));
    return {
      ...paginate(items, list.total, q),
      tabs,
      kpis: { drafts: counts.DRAFT ?? 0, toApprove: counts.PENDING_APPROVAL ?? 0, toShip: counts.APPROVED ?? 0, ...extra },
    };
  }

  private async load(actor: AuthContext, id: string): Promise<SupplierReturnState> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const accessible = new Set(await this.scope.resolve(actor));
    const ret = await this.repo.find(organizationId, id);
    if (!ret || !accessible.has(ret.stockPointId)) throw new EntityNotFoundError('Devolução', id);
    return ret;
  }

  private assertAction(actor: AuthContext, r: SupplierReturnState, action: SupplierReturnAction): void {
    if (supplierReturnActions(actor, r, true).includes(action)) return;
    if (!actionExistsInStatus(r.status, action)) throw new BusinessRuleViolationError(RETURN_STATUS_HINT[action], 'SUPPLIER_RETURN_INVALID_STATE');
    if ((action === 'APPROVE' || action === 'REJECT') && r.createdById === actor.userId) {
      throw new AccessDeniedError('Quem criou a devolução não a pode aprovar (segregação de funções)');
    }
    if (action === 'APPROVE' || action === 'REJECT') {
      throw new AccessDeniedError('A aprovação de devoluções acima do limite está reservada ao Administrador da UN');
    }
    throw new AccessDeniedError('Não tem permissão para esta operação nesta devolução');
  }

  async get(actor: AuthContext, id: string): Promise<SupplierReturnDetail> {
    const state = await this.load(actor, id);
    const data = (await this.repo.detail(state.organizationId, id))!;
    const r = data.ret;
    const productIds = r.lines.map((l) => l.productId);
    const [products, stock, receipt] = await Promise.all([
      this.productMap(r.organizationId, productIds),
      this.repo.stockAt(r.stockPointId, productIds),
      r.receiptId ? this.repo.receipt(r.organizationId, r.receiptId) : Promise.resolve(null),
    ]);
    const receiptLines = new Map((receipt?.lines ?? []).map((l) => [l.id, l]));
    const returned = await this.repo.returnedByReceiptLine([...receiptLines.keys()], r.id);
    const open = CANCELLABLE_RETURN_STATUSES.includes(r.status);

    const lines: ReturnLineView[] = r.lines.map((l) => {
      const rl = l.receiptLineId ? receiptLines.get(l.receiptLineId) : undefined;
      return {
        ...l,
        value: Math.round(l.quantity * l.unitCost * 100) / 100,
        product: products.get(l.productId)!,
        receivedQty: rl ? rl.quantity : null,
        returnableQty: rl ? returnableQuantity(rl.quantity, returned.get(rl.id) ?? 0) : null,
        stock: stockOf(stock, l.productId, l.lotNumber),
      };
    });
    const value = r.status === 'DRAFT' ? returnTotal(lines) : r.totalValue || returnTotal(lines);
    return {
      ...data,
      ret: { ...r, lines },
      totals: { lines: lines.length, quantity: r3(lines.reduce((s, l) => s + l.quantity, 0)), value },
      approvalLimit: data.point.returnApprovalLimit,
      requiresApproval: submissionStatus(value, data.point.returnApprovalLimit) === 'PENDING_APPROVAL',
      stockIssues: open ? stockExcesses(lines, stock.balances, lotQuantities(stock)) : [],
      actions: supplierReturnActions(actor, r, true),
    };
  }

  /** Passo 2 — linhas da receção original com as quantidades ainda devolvíveis. */
  async receiptSource(actor: AuthContext, receiptId: string, excludeReturnId?: string): Promise<ReceiptReturnSource> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const accessible = new Set(await this.scope.resolve(actor));
    const receipt = await this.repo.receipt(organizationId, receiptId);
    if (!receipt || !accessible.has(receipt.stockPointId)) throw new EntityNotFoundError('Receção', receiptId);
    assertReceiptReturnable(receipt);
    const productIds = receipt.lines.map((l) => l.productId);
    const [products, stock, returned] = await Promise.all([
      this.productMap(organizationId, productIds),
      this.repo.stockAt(receipt.stockPointId, productIds),
      this.repo.returnedByReceiptLine(receipt.lines.map((l) => l.id), excludeReturnId),
    ]);
    return {
      receipt: {
        id: receipt.id,
        number: receipt.number,
        supplierId: receipt.supplierId,
        stockPointId: receipt.stockPointId,
        documentType: receipt.documentType,
        documentNumber: receipt.documentNumber,
        receivedDate: receipt.receivedDate,
      },
      lines: receipt.lines
        .filter((l) => l.quantity > 0)
        .map((l) => {
          const returnedQty = returned.get(l.id) ?? 0;
          return {
            receiptLineId: l.id,
            lineNo: l.lineNo,
            product: products.get(l.productId)!,
            lotNumber: l.lotNumber,
            expiryDate: l.expiryDate,
            unitCost: l.unitCost,
            receivedQty: l.quantity,
            returnedQty,
            returnableQty: returnableQuantity(l.quantity, returnedQty),
            stock: stockOf(stock, l.productId, l.lotNumber),
          };
        }),
    };
  }

  /** Stock e lotes no ponto (formulário: disponível, lotes existentes e custo atual). */
  async stock(actor: AuthContext, q: ReturnStockQueryDto): Promise<ReturnStockResult> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const accessible = new Set(await this.scope.resolve(actor));
    const point = await this.repo.point(organizationId, q.stockPointId);
    if (!point || !accessible.has(point.id)) throw new EntityNotFoundError('Ponto de Stock', q.stockPointId);
    const ids = [...new Set(q.productIds ?? [])];
    const [products, stock] = await Promise.all([this.productMap(organizationId, ids), this.repo.stockAt(point.id, ids)]);
    return {
      point: { id: point.id, name: point.name, businessUnitName: point.businessUnitName, currency: point.currency, approvalLimit: point.returnApprovalLimit },
      products: ids
        .map((id) => products.get(id))
        .filter((p): p is ReturnProduct => !!p)
        .map((p) => {
          const b = stock.balances.get(p.id) ?? { quantity: 0, reserved: 0 };
          return {
            product: p,
            quantity: b.quantity,
            reserved: b.reserved,
            available: Math.max(r3(b.quantity - b.reserved), 0),
            lots: p.tracksExpiry ? (stock.lots.get(p.id) ?? []) : [],
          };
        }),
    };
  }

  // ─── Comandos ──────────────────────────────────────────────────────────────

  async save(actor: AuthContext, dto: SaveSupplierReturnDto, id?: string): Promise<{ id: string; status: SupplierReturnStatus; number?: string }> {
    const organizationId = AccessPolicy.organizationOf(actor);
    if (!isReturnManager(actor)) throw new AccessDeniedError('Só o Gestor de Stock ou o Administrador podem registar devoluções');
    const accessible = new Set(await this.scope.resolve(actor));
    let current: SupplierReturnState | null = null;
    if (id) {
      current = await this.load(actor, id);
      this.assertAction(actor, current, 'EDIT');
    }

    const point = await this.repo.point(organizationId, dto.stockPointId);
    if (!point || !accessible.has(point.id)) throw new EntityNotFoundError('Ponto de Stock', dto.stockPointId);
    if (!point.active || !point.businessUnitActive) throw new InvalidDataError(`O ponto "${point.name}" não está ativo`);
    const supplier = await this.repo.supplier(organizationId, dto.supplierId);
    if (!supplier) throw new EntityNotFoundError('Fornecedor', dto.supplierId);
    if (!supplier.active && current?.supplierId !== supplier.id) throw new InvalidDataError(`O fornecedor "${supplier.name}" está inativo`);

    let receipt: ReceiptSource | null = null;
    if (dto.receiptId) {
      receipt = await this.repo.receipt(organizationId, dto.receiptId);
      if (!receipt) throw new EntityNotFoundError('Receção', dto.receiptId);
      assertReceiptReturnable(receipt);
      if (receipt.supplierId !== supplier.id) throw new InvalidDataError('A receção original é de outro fornecedor', 'RECEIPT_SUPPLIER_MISMATCH');
      if (receipt.stockPointId !== point.id) throw new InvalidDataError('A receção original foi registada noutro ponto de stock', 'RECEIPT_POINT_MISMATCH');
    }

    const lines = await this.buildLines(organizationId, point, receipt, dto.lines, current?.id);
    const header: ReturnHeaderData = {
      stockPointId: point.id,
      businessUnitId: point.businessUnitId,
      supplierId: supplier.id,
      receiptId: receipt?.id ?? null,
      reason: dto.reason,
      notes: dto.notes?.trim() || null,
    };
    // "Guardar e submeter": valida o stock antes de gravar, para não deixar um rascunho órfão
    if (dto.submit) await this.assertStock({ stockPointId: point.id, lines });
    const total = returnTotal(lines);
    let savedId: string;
    if (current) {
      await this.repo.update(organizationId, current.id, actor.userId, header, lines, total);
      savedId = current.id;
    } else {
      savedId = await this.repo.create(organizationId, actor.userId, header, lines, total);
    }
    await this.log(actor, current ? 'SUPPLIER_RETURN_UPDATED' : 'SUPPLIER_RETURN_CREATED', savedId, {
      stockPointId: point.id,
      supplierId: supplier.id,
      receiptId: header.receiptId,
      reason: header.reason,
      lines: lines.length,
      totalValue: total,
    });
    if (!dto.submit) return { id: savedId, status: 'DRAFT' };
    const submitted = await this.submit(actor, savedId);
    return { id: savedId, ...submitted };
  }

  /**
   * Passos 2–3 — valida as linhas: produto, lote existente no ponto (produtos com validade),
   * quantidade, custo (da receção ou atual) e limite face à receção original.
   */
  private async buildLines(
    organizationId: string,
    point: ReturnPoint,
    receipt: ReceiptSource | null,
    input: SaveSupplierReturnDto['lines'],
    excludeReturnId?: string,
  ): Promise<ReturnLineData[]> {
    const productIds = input.map((l) => l.productId);
    const [products, stock] = await Promise.all([this.productMap(organizationId, productIds), this.repo.stockAt(point.id, productIds)]);
    const receiptLines = new Map((receipt?.lines ?? []).map((l) => [l.id, l]));
    const used = new Set<string>();

    const lines: ReturnLineData[] = input.map((l) => {
      const p = products.get(l.productId);
      if (!p) throw new EntityNotFoundError('Produto', l.productId);
      let lotNumber = p.tracksExpiry ? l.lotNumber?.trim() || null : null;
      let receiptLineId: string | null = null;
      let unitCost = p.costPrice;

      if (receipt) {
        const rl = l.receiptLineId
          ? receiptLines.get(l.receiptLineId)
          : receipt.lines.find((x) => x.productId === p.id && (!lotNumber || x.lotNumber === lotNumber));
        if (!rl || rl.productId !== p.id) {
          throw new InvalidDataError(`"${p.name}" não consta da receção ${receipt.number ?? 'original'}`, 'PRODUCT_NOT_IN_RECEIPT');
        }
        if (p.tracksExpiry && rl.lotNumber) {
          if (lotNumber && lotNumber !== rl.lotNumber) {
            throw new InvalidDataError(`"${p.name}": o lote ${lotNumber} não corresponde ao lote recebido (${rl.lotNumber})`, 'LOT_NOT_IN_RECEIPT');
          }
          lotNumber = rl.lotNumber;
        }
        receiptLineId = rl.id;
        unitCost = rl.unitCost;
      }

      let expiryDate: Date | null = null;
      if (p.tracksExpiry) {
        if (!lotNumber) throw new InvalidDataError(`"${p.name}" controla validade: indique o lote a devolver`, 'LOT_REQUIRED');
        const lot = (stock.lots.get(p.id) ?? []).find((x) => x.lotNumber === lotNumber);
        if (!lot) throw new InvalidDataError(`"${p.name}": o lote ${lotNumber} não existe com stock em ${point.name}`, 'LOT_NOT_AT_POINT');
        expiryDate = lot.expiryDate;
      }

      const key = `${p.id}|${lotNumber ?? ''}|${receiptLineId ?? ''}`;
      if (used.has(key)) throw new InvalidDataError(`"${p.name}"${lotNumber ? ` (lote ${lotNumber})` : ''} está repetido: some as quantidades numa única linha`);
      used.add(key);

      return { productId: p.id, receiptLineId, lotNumber, expiryDate, quantity: r3(l.quantity), unitCost, notes: l.notes?.trim() || null };
    });

    if (receipt) {
      const ids = [...new Set(lines.map((l) => l.receiptLineId!))];
      const returned = await this.repo.returnedByReceiptLine(ids, excludeReturnId);
      const limits = new Map(ids.map((rid) => [rid, returnableQuantity(receiptLines.get(rid)!.quantity, returned.get(rid) ?? 0)]));
      const excess = exceedingLimits(
        lines.map((l) => ({ key: l.receiptLineId!, quantity: l.quantity })),
        limits,
      );
      if (excess.length) {
        const items = excess.map((e) => {
          const rl = receiptLines.get(e.key)!;
          return {
            productId: rl.productId,
            product: products.get(rl.productId)!.name,
            lotNumber: rl.lotNumber,
            requested: e.requested,
            received: rl.quantity,
            alreadyReturned: returned.get(e.key) ?? 0,
            returnable: e.returnable,
          };
        });
        const text = items
          .map((i) => `"${i.product}"${i.lotNumber ? ` (lote ${i.lotNumber})` : ''}: máximo ${i.returnable} (recebido ${i.received}, já devolvido ${i.alreadyReturned})`)
          .join('; ');
        throw new ReturnExceedsReceivedError(`Não pode devolver mais do que o recebido na receção ${receipt.number ?? ''}. ${text}`, items);
      }
    }
    return lines;
  }

  /** Passos 4–5 — numeração, valor e encaminhamento para aprovação ou expedição. */
  async submit(actor: AuthContext, id: string): Promise<{ status: SupplierReturnStatus; number: string }> {
    const ret = await this.load(actor, id);
    this.assertAction(actor, ret, 'SUBMIT');
    if (!ret.lines.length) throw new InvalidDataError('Adicione pelo menos uma linha antes de submeter');
    const point = (await this.repo.point(ret.organizationId, ret.stockPointId))!;
    if (!point.active || !point.businessUnitActive) throw new InvalidDataError(`O ponto "${point.name}" não está ativo`);
    await this.assertStock(ret);
    const total = returnTotal(ret.lines);
    const status = submissionStatus(total, point.returnApprovalLimit);
    const number = await this.repo.submit({ ret, point, actorId: actor.userId, status, totalValue: total });
    await this.log(actor, 'SUPPLIER_RETURN_SUBMITTED', id, { number, status, totalValue: total, approvalLimit: point.returnApprovalLimit });
    if (status === 'PENDING_APPROVAL') {
      await this.notify(actor, ret, number, 'SUPPLIER_RETURN_PENDING_APPROVAL', { businessUnitAdmins: [ret.businessUnitId], superAdmins: true },
        `Devolução ${number} a aguardar aprovação`,
        `${actor.name} submeteu a devolução a fornecedor ${number} (${point.name}) com o valor de ${total.toFixed(2)}, acima do limite da UN.`);
    }
    return { status, number };
  }

  async approve(actor: AuthContext, id: string, comment?: string): Promise<{ status: SupplierReturnStatus }> {
    const ret = await this.load(actor, id);
    this.assertAction(actor, ret, 'APPROVE');
    await this.repo.approve(ret.organizationId, id, actor.userId, comment?.trim() || null);
    await this.log(actor, 'SUPPLIER_RETURN_APPROVED', id, { totalValue: ret.totalValue });
    await this.notify(actor, ret, ret.number, 'SUPPLIER_RETURN_DECIDED', { userIds: [ret.createdById] }, `Devolução ${ret.number ?? ''} aprovada`, `A devolução ${ret.number ?? ''} foi aprovada por ${actor.name} e pode ser expedida.`);
    return { status: 'APPROVED' };
  }

  async reject(actor: AuthContext, id: string, reason: string): Promise<{ status: SupplierReturnStatus }> {
    const ret = await this.load(actor, id);
    this.assertAction(actor, ret, 'REJECT');
    await this.repo.reject(ret.organizationId, id, actor.userId, reason.trim());
    await this.log(actor, 'SUPPLIER_RETURN_REJECTED', id, { reason });
    await this.notify(actor, ret, ret.number, 'SUPPLIER_RETURN_DECIDED', { userIds: [ret.createdById] }, `Devolução ${ret.number ?? ''} rejeitada`, `A devolução ${ret.number ?? ''} foi rejeitada por ${actor.name}. Motivo: ${reason.trim()}`);
    return { status: 'REJECTED' };
  }

  /** Passo 6 — o operador confirma a saída. */
  async ship(actor: AuthContext, id: string): Promise<{ status: SupplierReturnStatus }> {
    const ret = await this.load(actor, id);
    this.assertAction(actor, ret, 'SHIP');
    await this.assertStock(ret);
    await this.repo.ship(ret, actor.userId);
    await this.log(actor, 'SUPPLIER_RETURN_SHIPPED', id, { number: ret.number, lines: ret.lines.length, totalValue: ret.totalValue });
    return { status: 'SHIPPED' };
  }

  async cancel(actor: AuthContext, id: string, reason: string): Promise<{ status: SupplierReturnStatus }> {
    const ret = await this.load(actor, id);
    this.assertAction(actor, ret, 'CANCEL');
    await this.repo.cancel(ret.organizationId, id, ret.status, actor.userId, reason.trim());
    await this.log(actor, 'SUPPLIER_RETURN_CANCELLED', id, { reason, previousStatus: ret.status });
    return { status: 'CANCELLED' };
  }

  /** Passo 7 — resolução com o fornecedor (informativa). */
  async resolve(actor: AuthContext, id: string, dto: ResolveReturnDto): Promise<{ status: SupplierReturnStatus }> {
    const ret = await this.load(actor, id);
    this.assertAction(actor, ret, 'RESOLVE');
    await this.repo.resolve(ret.organizationId, id, actor.userId, dto.resolution, dto.note?.trim() || null);
    await this.log(actor, 'SUPPLIER_RETURN_RESOLVED', id, { resolution: dto.resolution, note: dto.note ?? null });
    return { status: ret.status };
  }

  /** Nota de Devolução — conta as impressões (Original, 2.ª via, …). */
  async recordPrint(actor: AuthContext, id: string): Promise<{ printCount: number }> {
    const ret = await this.load(actor, id);
    this.assertAction(actor, ret, 'PRINT');
    const printCount = await this.repo.recordPrint(ret.organizationId, id, actor.userId);
    await this.log(actor, printCount > 1 ? 'SUPPLIER_RETURN_NOTE_REPRINTED' : 'SUPPLIER_RETURN_NOTE_PRINTED', id, { printCount });
    return { printCount };
  }

  // ─── Auxiliares ────────────────────────────────────────────────────────────

  /** Critério "Stock não negativo": disponível por produto e quantidade do lote (submissão e expedição). */
  private async assertStock(ret: { stockPointId: string; lines: ReturnLineData[] }): Promise<void> {
    const stock = await this.repo.stockAt(ret.stockPointId, ret.lines.map((l) => l.productId));
    const excess = stockExcesses(ret.lines, stock.balances, lotQuantities(stock));
    if (!excess.length) return;
    throw new InsufficientStockError(
      excess.map((e) => ({ stockPointId: ret.stockPointId, productId: e.productId, requested: e.requested, available: e.available, lotNumber: e.lotNumber ?? undefined })),
      `Stock insuficiente para devolver ${excess.length} linha(s): reduza as quantidades ou atualize o stock.`,
    );
  }

  private async productMap(organizationId: string, ids: string[]): Promise<Map<string, ReturnProduct>> {
    return new Map((await this.repo.products(organizationId, ids)).map((p) => [p.id, p]));
  }
}

function assertReceiptReturnable(receipt: ReceiptSource): void {
  if (receipt.status !== 'CONFIRMED') {
    throw new InvalidDataError('Só é possível devolver mercadoria de receções confirmadas', 'RECEIPT_NOT_CONFIRMED');
  }
}

function lotQuantities(stock: StockAtPoint): Map<string, number> {
  const map = new Map<string, number>();
  for (const [productId, lots] of stock.lots) for (const l of lots) map.set(lotKey(productId, l.lotNumber), l.quantity);
  return map;
}

function stockOf(stock: StockAtPoint, productId: string, lotNumber: string | null) {
  const b = stock.balances.get(productId) ?? { quantity: 0, reserved: 0 };
  const lot = lotNumber ? (stock.lots.get(productId) ?? []).find((l) => l.lotNumber === lotNumber) : undefined;
  return { available: Math.max(r3(b.quantity - b.reserved), 0), lotQuantity: lotNumber ? (lot?.quantity ?? 0) : null };
}
