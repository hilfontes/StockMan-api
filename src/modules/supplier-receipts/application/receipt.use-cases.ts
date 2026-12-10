import { Inject, Injectable } from '@nestjs/common';
import { Paginated, paginate } from '@/shared/application/dtos/pagination.dto';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { INotifier, NOTIFIER, RECIPIENT_ROLES } from '@/shared/application/ports/notifier.port';
import { IStockPointScope, STOCK_POINT_SCOPE } from '@/shared/application/ports/stock-point-scope.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { AccessDeniedError, BusinessRuleViolationError, EntityNotFoundError, InvalidDataError } from '@/shared/domain/errors/domain.error';
import {
  LineWarning,
  RECEIPT_TABS,
  ReceiptAction,
  ReceiptStatus,
  ReceiptTab,
  costVariancePct,
  isReceiptManager,
  isReceiptOperator,
  lineWarnings,
  receiptActions,
  startOfDay,
  weightedCost,
} from '../domain/receipt-policy';
import {
  ISupplierReceiptRepository,
  RECEIPT_REPOSITORY,
  ReceiptDetailData,
  ReceiptHeaderData,
  ReceiptLineData,
  ReceiptListRow,
  ReceiptPoint,
  ReceiptProduct,
  ReceiptState,
} from '../domain/receipt-repository.interface';
import { ListReceiptsQueryDto, SaveReceiptDto } from './receipt.dtos';

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const dateOrNull = (s?: string) => (s ? new Date(s) : null);

export interface ReceiptListResult extends Paginated<ReceiptListRow & { actions: ReceiptAction[] }> {
  tabs: Record<ReceiptTab, number>;
}

export type ReceiptDetail = Omit<ReceiptDetailData, 'receipt'> & {
  receipt: Omit<ReceiptDetailData['receipt'], 'lines'> & {
    lines: (ReceiptDetailData['receipt']['lines'][number] & {
      product: ReceiptProduct;
      value: number;
      costVariancePct: number | null;
      warnings: LineWarning[];
    })[];
  };
  totals: { lines: number; quantity: number; rejected: number; value: number };
  duplicates: { id: string; number: string | null; status: ReceiptStatus }[];
  actions: ReceiptAction[];
  /** A2 — a confirmação por este utilizador ficará pendente de aprovação. */
  requiresApproval: boolean;
};

/** UC-T08 — Registar Receção de Stock de Fornecedor. */
@Injectable()
export class SupplierReceiptUseCases {
  constructor(
    @Inject(RECEIPT_REPOSITORY) private readonly repo: ISupplierReceiptRepository,
    @Inject(STOCK_POINT_SCOPE) private readonly scope: IStockPointScope,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
    @Inject(NOTIFIER) private readonly notifier: INotifier,
  ) {}

  private async log(actor: AuthContext, action: string, id: string, after?: unknown) {
    await this.audit.record({ organizationId: actor.organizationId, userId: actor.userId, action, entityType: 'SupplierReceipt', entityId: id, after });
  }

  async list(actor: AuthContext, q: ListReceiptsQueryDto): Promise<ReceiptListResult> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const scopeIds = await this.scope.resolve(actor, { businessUnitId: q.businessUnitId, stockPointId: q.stockPointId });
    const filter = {
      organizationId,
      scopeIds,
      search: q.search?.trim() || undefined,
      supplierId: q.supplierId,
      from: q.from ? new Date(q.from) : undefined,
      to: q.to ? new Date(new Date(q.to).getTime() + 86_400_000) : undefined,
      page: q.page,
      pageSize: q.pageSize,
    };
    const [list, counts] = await Promise.all([
      this.repo.list({ ...filter, statuses: RECEIPT_TABS[q.tab ?? 'ALL'] }),
      this.repo.statusCounts(filter),
    ]);
    const tabs = Object.fromEntries(
      (Object.keys(RECEIPT_TABS) as ReceiptTab[]).map((t) => [t, RECEIPT_TABS[t].reduce((s, st) => s + (counts[st] ?? 0), 0)]),
    ) as Record<ReceiptTab, number>;
    const items = list.items.map((r) => ({ ...r, actions: receiptActions(actor, r, true) }));
    return { ...paginate(items, list.total, q), tabs };
  }

  private async load(actor: AuthContext, id: string): Promise<{ receipt: ReceiptState; accessible: Set<string> }> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const accessible = new Set(await this.scope.resolve(actor));
    const receipt = await this.repo.find(organizationId, id);
    if (!receipt || !accessible.has(receipt.stockPointId)) throw new EntityNotFoundError('Receção', id);
    return { receipt, accessible };
  }

  private assertAction(actor: AuthContext, r: ReceiptState, action: ReceiptAction): void {
    if (receiptActions(actor, r, true).includes(action)) return;
    throw new AccessDeniedError('Operação não permitida no estado atual da receção ou para o seu perfil');
  }

  async get(actor: AuthContext, id: string): Promise<ReceiptDetail> {
    await this.load(actor, id);
    const organizationId = AccessPolicy.organizationOf(actor);
    const data = (await this.repo.detail(organizationId, id))!;
    const r = data.receipt;
    const products = new Map((await this.repo.products(organizationId, r.lines.map((l) => l.productId))).map((p) => [p.id, p]));
    const duplicates = r.documentNumber ? await this.repo.duplicates(organizationId, r.supplierId, r.documentNumber, r.id) : [];
    let quantity = 0;
    let rejected = 0;
    let value = 0;
    const lines = r.lines.map((l) => {
      const product = products.get(l.productId)!;
      const qty = r.status === 'EXPECTED' ? (l.expectedQty ?? l.quantity) : l.quantity;
      quantity += qty;
      rejected += l.rejectedQty;
      value += qty * l.unitCost;
      return {
        ...l,
        product,
        value: Math.round(qty * l.unitCost * 100) / 100,
        costVariancePct: costVariancePct(l.unitCost, product.costPrice),
        warnings: ['CONFIRMED', 'VOIDED', 'CANCELLED'].includes(r.status) ? [] : lineWarnings(l, product, data.point),
      };
    });
    return {
      ...data,
      receipt: { ...r, lines },
      totals: { lines: lines.length, quantity: r3(quantity), rejected: r3(rejected), value: Math.round(value * 100) / 100 },
      duplicates,
      actions: receiptActions(actor, r, true),
      requiresApproval: !isReceiptManager(actor) && lines.some((l) => l.warnings.some((w) => w.code === 'COST_VARIANCE')),
    };
  }

  async save(actor: AuthContext, dto: SaveReceiptDto, id?: string): Promise<{ id: string; status: ReceiptStatus; number?: string }> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const accessible = new Set(await this.scope.resolve(actor));
    if (!isReceiptOperator(actor)) throw new AccessDeniedError('Não tem permissão para registar receções');
    if (dto.expected && !isReceiptManager(actor)) throw new AccessDeniedError('Só o Gestor de Stock pode registar receções previstas');

    let current: ReceiptState | null = null;
    if (id) {
      current = (await this.load(actor, id)).receipt;
      const allowed = receiptActions(actor, current, true);
      if (!allowed.includes('EDIT') && !allowed.includes('RECEIVE')) {
        throw new AccessDeniedError('Esta receção já não pode ser alterada');
      }
    }
    const point = await this.repo.point(organizationId, dto.stockPointId);
    if (!point || !accessible.has(point.id)) throw new EntityNotFoundError('Ponto de Stock', dto.stockPointId);
    if (!point.active || !point.canReceiveFromSuppliers) {
      throw new InvalidDataError(`O ponto "${point.name}" não pode receber de fornecedores`);
    }
    const supplier = await this.repo.supplier(organizationId, dto.supplierId);
    if (!supplier) throw new EntityNotFoundError('Fornecedor', dto.supplierId);
    if (!supplier.active && current?.supplierId !== supplier.id) throw new InvalidDataError(`O fornecedor "${supplier.name}" está inativo`);

    const products = new Map((await this.repo.products(organizationId, dto.lines.map((l) => l.productId))).map((p) => [p.id, p]));
    const lines: ReceiptLineData[] = dto.lines.map((l) => {
      const p = products.get(l.productId);
      if (!p) throw new EntityNotFoundError('Produto', l.productId);
      if (!p.active) throw new InvalidDataError(`O produto "${p.name}" está inativo`, 'PRODUCT_INACTIVE');
      return {
        productId: l.productId,
        expectedQty: l.expectedQty !== undefined ? r3(l.expectedQty) : null,
        quantity: r3(l.quantity),
        rejectedQty: r3(l.rejectedQty ?? 0),
        unitCost: l.unitCost,
        lotNumber: p.tracksExpiry ? l.lotNumber?.trim() || null : null,
        expiryDate: p.tracksExpiry ? dateOrNull(l.expiryDate) : null,
        notes: l.notes?.trim() || null,
      };
    });
    // Mesmo produto e lote só uma vez por receção.
    const keys = new Set<string>();
    for (const l of lines) {
      const k = `${l.productId}|${l.lotNumber ?? ''}`;
      if (keys.has(k)) throw new InvalidDataError(`Produto "${products.get(l.productId)!.name}" repetido com o mesmo lote`);
      keys.add(k);
    }
    const header: ReceiptHeaderData = {
      stockPointId: point.id,
      businessUnitId: point.businessUnitId,
      supplierId: supplier.id,
      documentType: dto.documentType ?? null,
      documentNumber: dto.documentNumber?.trim() || null,
      documentDate: dateOrNull(dto.documentDate),
      expectedDate: dateOrNull(dto.expectedDate),
      receivedDate: dateOrNull(dto.receivedDate),
      orderNumber: dto.orderNumber?.trim() || null,
      updateCostPrice: dto.updateCostPrice ?? false,
      notes: dto.notes?.trim() || null,
    };

    const status: ReceiptStatus = dto.expected ? 'EXPECTED' : 'IN_PROGRESS';
    let savedId: string;
    if (current) {
      await this.repo.update(organizationId, current.id, actor.userId, ['EXPECTED', 'IN_PROGRESS', 'PENDING_APPROVAL'], status, header, lines);
      savedId = current.id;
    } else {
      savedId = await this.repo.create(organizationId, actor.userId, status, header, lines);
    }
    await this.log(actor, current ? 'SUPPLIER_RECEIPT_UPDATED' : 'SUPPLIER_RECEIPT_CREATED', savedId, { status, lines: lines.length });
    if (!dto.confirm) return { id: savedId, status };
    const result = await this.confirm(actor, savedId, dto.keepRemainderOpen ?? false);
    return { id: savedId, ...result };
  }

  async confirm(actor: AuthContext, id: string, keepRemainderOpen: boolean): Promise<{ status: ReceiptStatus; number?: string; remainderId?: string | null }> {
    const { receipt } = await this.load(actor, id);
    this.assertAction(actor, receipt, receipt.status === 'EXPECTED' ? 'RECEIVE' : 'CONFIRM');
    const { point, products } = await this.validateForConfirmation(actor, receipt);

    // A2 — variação de custo acima do limite: a confirmação fica pendente de aprovação do Gestor.
    const varianceLines = receipt.lines.filter((l) => {
      const v = costVariancePct(l.unitCost, products.get(l.productId)!.costPrice);
      return l.quantity > 0 && v !== null && Math.abs(v) > point.costVarianceAlertPct;
    });
    if (varianceLines.length && !isReceiptManager(actor)) {
      await this.repo.requestApproval(receipt.organizationId, id, actor.userId, [
        `Variação de custo acima de ${point.costVarianceAlertPct}% em ${varianceLines.length} linha(s)`,
      ]);
      await this.log(actor, 'SUPPLIER_RECEIPT_APPROVAL_REQUESTED', id);
      // A2 — pendente de aprovação do Gestor de Stock / Admin da UN do ponto.
      await this.notifier.notify({
        organizationId: receipt.organizationId,
        actorId: actor.userId,
        type: 'SUPPLIER_RECEIPT_PENDING_APPROVAL',
        recipients: { stockPoints: { ids: [receipt.stockPointId], roles: RECIPIENT_ROLES.MANAGERS } },
        title: `Receção de fornecedor a aguardar aprovação (${point.name})`,
        body: `${actor.name} conferiu uma receção${receipt.documentNumber ? ` (documento ${receipt.documentNumber})` : ''} com variação de custo acima de ${point.costVarianceAlertPct}% em ${varianceLines.length} linha(s). Reveja e confirme.`,
        link: `/rececao/${id}`,
        entity: { type: 'SupplierReceipt', id },
        details: [['Ponto de stock', point.name], ['Documento', receipt.documentNumber ?? '—']],
      });
      return { status: 'PENDING_APPROVAL' };
    }
    return this.applyConfirmation(actor, receipt, point, products, keepRemainderOpen);
  }

  async approve(actor: AuthContext, id: string): Promise<{ status: ReceiptStatus; number?: string }> {
    const { receipt } = await this.load(actor, id);
    this.assertAction(actor, receipt, 'APPROVE');
    const { point, products } = await this.validateForConfirmation(actor, receipt);
    return this.applyConfirmation(actor, receipt, point, products, false);
  }

  private async validateForConfirmation(actor: AuthContext, r: ReceiptState) {
    const point = (await this.repo.point(r.organizationId, r.stockPointId))!;
    if (!point.active || !point.canReceiveFromSuppliers) throw new InvalidDataError(`O ponto "${point.name}" não pode receber de fornecedores`);
    if (!r.documentType || !r.documentNumber) {
      throw new InvalidDataError('Indique o tipo e o nº do documento do fornecedor antes de confirmar', 'SUPPLIER_DOCUMENT_REQUIRED');
    }
    if (!r.lines.some((l) => l.quantity > 0)) throw new InvalidDataError('Nenhuma quantidade recebida: registe as quantidades conformes');
    const products = new Map((await this.repo.products(r.organizationId, r.lines.map((l) => l.productId))).map((p) => [p.id, p]));
    const today = startOfDay(new Date());
    for (const l of r.lines.filter((x) => x.quantity > 0)) {
      const p = products.get(l.productId)!;
      if (!p.tracksExpiry) continue;
      if (!l.lotNumber || !l.expiryDate) {
        throw new InvalidDataError(`"${p.name}" controla validade: indique lote e validade`, 'LOT_REQUIRED');
      }
      if (startOfDay(l.expiryDate) <= today) {
        throw new InvalidDataError(`"${p.name}" (lote ${l.lotNumber}): a validade tem de ser futura`, 'EXPIRY_NOT_FUTURE');
      }
    }
    void actor;
    return { point, products };
  }

  private async applyConfirmation(
    actor: AuthContext,
    r: ReceiptState,
    point: ReceiptPoint,
    products: Map<string, ReceiptProduct>,
    keepRemainderOpen: boolean,
  ) {
    const costUpdates = r.updateCostPrice
      ? [...new Set(r.lines.map((l) => l.productId))].flatMap((productId) => {
          const newCost = weightedCost(r.lines.filter((l) => l.productId === productId && l.quantity > 0));
          const oldCost = products.get(productId)!.costPrice;
          return newCost !== null && Math.abs(newCost - oldCost) > 1e-6 ? [{ productId, oldCost, newCost }] : [];
        })
      : [];
    const remainder = keepRemainderOpen
      ? r.lines
          .filter((l) => l.expectedQty !== null)
          .map((l) => ({ productId: l.productId, expectedQty: r3((l.expectedQty ?? 0) - l.quantity - l.rejectedQty), unitCost: l.unitCost }))
          .filter((l) => l.expectedQty > 0)
      : [];
    const result = await this.repo.confirm({ receipt: r, point, actorId: actor.userId, costUpdates, remainder });
    await this.log(actor, 'SUPPLIER_RECEIPT_CONFIRMED', r.id, { number: result.number, costUpdates: costUpdates.length, remainderId: result.remainderId });
    return { status: 'CONFIRMED' as const, number: result.number, remainderId: result.remainderId };
  }

  async cancel(actor: AuthContext, id: string, reason: string): Promise<void> {
    const { receipt } = await this.load(actor, id);
    this.assertAction(actor, receipt, 'CANCEL');
    await this.repo.cancel(receipt.organizationId, id, receipt.status, actor.userId, reason.trim());
    await this.log(actor, 'SUPPLIER_RECEIPT_CANCELLED', id, { reason });
  }

  async void(actor: AuthContext, id: string, reason: string): Promise<void> {
    const { receipt } = await this.load(actor, id);
    if (receipt.status !== 'CONFIRMED') throw new BusinessRuleViolationError('Só receções confirmadas podem ser anuladas', 'RECEIPT_NOT_CONFIRMED');
    this.assertAction(actor, receipt, 'VOID');
    await this.repo.void(receipt, actor.userId, reason.trim());
    await this.log(actor, 'SUPPLIER_RECEIPT_VOIDED', id, { reason });
  }
}
