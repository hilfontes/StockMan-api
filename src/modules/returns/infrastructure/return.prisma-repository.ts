import { Injectable } from '@nestjs/common';
import { Prisma, SupplierReturnStatus as DbStatus } from '@prisma/client';
import { DomainError } from '@/shared/domain/errors/domain.error';
import { InsufficientStockError, StockShortfall } from '@/shared/domain/errors/stock.errors';
import { PrismaService } from '@/shared/infrastructure/database/prisma.service';
import { MovementInput, StockLedger, nextDocumentNumber, recordEvent, round } from '@/shared/infrastructure/stock/stock-ledger';
import {
  COUNTING_STATUSES,
  COUNTING_TRANSFER_STATUSES,
  SupplierReturnResolution,
  SupplierReturnStatus,
  TransferReturnReason,
  r2,
} from '../domain/return-policy';
import {
  CreateTransferReturnCommand,
  IReturnRepository,
  PreviousTransferReturn,
  ReceiptSource,
  ReturnHeaderData,
  ReturnLineData,
  ReturnPoint,
  ReturnProduct,
  ReturnSupplier,
  StockAtPoint,
  StockLotInfo,
  SubmitReturnCommand,
  SupplierReturnDetailData,
  SupplierReturnListFilter,
  SupplierReturnListRow,
  SupplierReturnState,
  TransferSource,
} from '../domain/return-repository.interface';

const DOC = 'SUPPLIER_RETURN' as const;
const num = (d: Prisma.Decimal | number | null | undefined) => (d === null || d === undefined ? 0 : Number(d));
const numOrNull = (d: Prisma.Decimal | null | undefined) => (d === null || d === undefined ? null : Number(d));

class ReturnChangedError extends DomainError {
  constructor() {
    super('A devolução foi alterada por outro utilizador. Atualize a página e tente novamente.', 'SUPPLIER_RETURN_CHANGED', 409);
  }
}

const POINT_SELECT = {
  id: true,
  code: true,
  name: true,
  status: true,
  address: true,
  phone: true,
  businessUnit: {
    select: { id: true, code: true, name: true, nif: true, address: true, status: true, currency: true, returnApprovalLimit: true, returnAutoApproveTransfers: true },
  },
} satisfies Prisma.StockPointSelect;

function toPoint(p: Prisma.StockPointGetPayload<{ select: typeof POINT_SELECT }>): ReturnPoint {
  return {
    id: p.id,
    code: p.code,
    name: p.name,
    active: p.status === 'ACTIVE',
    address: p.address,
    phone: p.phone,
    businessUnitId: p.businessUnit.id,
    businessUnitCode: p.businessUnit.code,
    businessUnitName: p.businessUnit.name,
    businessUnitNif: p.businessUnit.nif,
    businessUnitAddress: p.businessUnit.address,
    businessUnitActive: p.businessUnit.status === 'ACTIVE',
    currency: p.businessUnit.currency,
    returnApprovalLimit: num(p.businessUnit.returnApprovalLimit),
    returnAutoApproveTransfers: p.businessUnit.returnAutoApproveTransfers,
  };
}

function toSupplier(s: Prisma.SupplierGetPayload<object>): ReturnSupplier {
  return {
    id: s.id,
    code: s.code,
    name: s.name,
    nif: s.nif,
    address: s.address,
    phone: s.phone,
    email: s.email,
    contactName: s.contactName,
    active: s.status === 'ACTIVE',
  };
}

type ReturnRecord = Prisma.SupplierReturnGetPayload<{ include: { lines: true } }>;

function toState(r: ReturnRecord): SupplierReturnState {
  return {
    id: r.id,
    organizationId: r.organizationId,
    businessUnitId: r.businessUnitId,
    stockPointId: r.stockPointId,
    supplierId: r.supplierId,
    receiptId: r.receiptId,
    number: r.number,
    status: r.status,
    reason: r.reason,
    notes: r.notes,
    totalValue: num(r.totalValue),
    createdById: r.createdById,
    printCount: r.printCount,
    lines: [...r.lines]
      .sort((a, b) => a.lineNo - b.lineNo)
      .map((l) => ({
        id: l.id,
        lineNo: l.lineNo,
        productId: l.productId,
        receiptLineId: l.receiptLineId,
        lotNumber: l.lotNumber,
        expiryDate: l.expiryDate,
        quantity: num(l.quantity),
        unitCost: num(l.unitCost),
        notes: l.notes,
      })),
  };
}

@Injectable()
export class ReturnPrismaRepository implements IReturnRepository {
  constructor(private readonly prisma: PrismaService) {}

  // ─── Referências ───────────────────────────────────────────────────────────

  async point(organizationId: string, id: string): Promise<ReturnPoint | null> {
    const p = await this.prisma.stockPoint.findFirst({ where: { id, organizationId }, select: POINT_SELECT });
    return p ? toPoint(p) : null;
  }

  async supplier(organizationId: string, id: string): Promise<ReturnSupplier | null> {
    const s = await this.prisma.supplier.findFirst({ where: { id, organizationId } });
    return s ? toSupplier(s) : null;
  }

  async products(organizationId: string, ids: string[]): Promise<ReturnProduct[]> {
    if (!ids.length) return [];
    const rows = await this.prisma.product.findMany({
      where: { organizationId, id: { in: [...new Set(ids)] } },
      select: { id: true, sku: true, name: true, status: true, tracksExpiry: true, costPrice: true, unitOfMeasure: { select: { code: true } } },
    });
    return rows.map((p) => ({
      id: p.id,
      sku: p.sku,
      name: p.name,
      active: p.status === 'ACTIVE',
      tracksExpiry: p.tracksExpiry,
      costPrice: num(p.costPrice),
      unitCode: p.unitOfMeasure.code,
    }));
  }

  async receipt(organizationId: string, id: string): Promise<ReceiptSource | null> {
    const r = await this.prisma.supplierReceipt.findFirst({ where: { id, organizationId }, include: { lines: { orderBy: { lineNo: 'asc' } } } });
    if (!r) return null;
    return {
      id: r.id,
      number: r.number,
      status: r.status,
      supplierId: r.supplierId,
      stockPointId: r.stockPointId,
      documentType: r.documentType,
      documentNumber: r.documentNumber,
      receivedDate: r.receivedDate,
      confirmedAt: r.confirmedAt,
      lines: r.lines.map((l) => ({
        id: l.id,
        lineNo: l.lineNo,
        productId: l.productId,
        quantity: num(l.quantity),
        unitCost: num(l.unitCost),
        lotNumber: l.lotNumber,
        expiryDate: l.expiryDate,
      })),
    };
  }

  async returnedByReceiptLine(receiptLineIds: string[], excludeReturnId?: string): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    if (!receiptLineIds.length) return result;
    const rows = await this.prisma.supplierReturnLine.groupBy({
      by: ['receiptLineId'],
      where: {
        receiptLineId: { in: receiptLineIds },
        supplierReturn: { status: { in: COUNTING_STATUSES as DbStatus[] }, ...(excludeReturnId ? { id: { not: excludeReturnId } } : {}) },
      },
      _sum: { quantity: true },
    });
    for (const r of rows) if (r.receiptLineId) result.set(r.receiptLineId, num(r._sum.quantity));
    return result;
  }

  async stockAt(stockPointId: string, productIds: string[]): Promise<StockAtPoint> {
    const ids = [...new Set(productIds)];
    const balances = new Map<string, { quantity: number; reserved: number }>();
    const lots = new Map<string, StockLotInfo[]>();
    if (!ids.length) return { balances, lots };
    const [rows, lotRows] = await Promise.all([
      this.prisma.stockBalance.findMany({ where: { stockPointId, productId: { in: ids } }, select: { productId: true, quantity: true, reserved: true } }),
      this.prisma.stockLot.findMany({
        where: { stockPointId, productId: { in: ids }, quantity: { gt: 0 } },
        orderBy: [{ expiryDate: 'asc' }, { lotNumber: 'asc' }],
        select: { productId: true, lotNumber: true, expiryDate: true, quantity: true },
      }),
    ]);
    for (const b of rows) balances.set(b.productId, { quantity: num(b.quantity), reserved: num(b.reserved) });
    for (const l of lotRows) {
      const list = lots.get(l.productId) ?? [];
      list.push({ lotNumber: l.lotNumber, expiryDate: l.expiryDate, quantity: num(l.quantity) });
      lots.set(l.productId, list);
    }
    return { balances, lots };
  }

  // ─── Devolução a fornecedor: leitura ───────────────────────────────────────

  async find(organizationId: string, id: string): Promise<SupplierReturnState | null> {
    const r = await this.prisma.supplierReturn.findFirst({ where: { id, organizationId }, include: { lines: true } });
    return r ? toState(r) : null;
  }

  async detail(organizationId: string, id: string): Promise<SupplierReturnDetailData | null> {
    const r = await this.prisma.supplierReturn.findFirst({
      where: { id, organizationId },
      include: {
        lines: true,
        supplier: true,
        stockPoint: { select: POINT_SELECT },
        receipt: { select: { id: true, number: true, documentType: true, documentNumber: true, receivedDate: true } },
      },
    });
    if (!r) return null;
    const events = await this.prisma.documentEvent.findMany({ where: { organizationId, documentType: DOC, documentId: id }, orderBy: { createdAt: 'asc' } });
    const userIds = [r.createdById, r.approvedById, r.rejectedById, r.shippedById, r.cancelledById, r.resolvedById, ...events.map((e) => e.userId)].filter(
      (x): x is string => !!x,
    );
    const users = new Map(
      (await this.prisma.user.findMany({ where: { id: { in: [...new Set(userIds)] } }, select: { id: true, name: true } })).map((u) => [u.id, u]),
    );
    const u = (uid: string | null) => (uid ? (users.get(uid) ?? null) : null);
    return {
      ret: {
        ...toState(r),
        createdAt: r.createdAt,
        submittedAt: r.submittedAt,
        approvedAt: r.approvedAt,
        rejectedAt: r.rejectedAt,
        rejectionReason: r.rejectionReason,
        shippedAt: r.shippedAt,
        cancelledAt: r.cancelledAt,
        cancellationReason: r.cancellationReason,
        resolution: r.resolution,
        resolutionNote: r.resolutionNote,
        resolvedAt: r.resolvedAt,
        users: {
          createdBy: u(r.createdById),
          approvedBy: u(r.approvedById),
          rejectedBy: u(r.rejectedById),
          shippedBy: u(r.shippedById),
          cancelledBy: u(r.cancelledById),
          resolvedBy: u(r.resolvedById),
        },
      },
      supplier: toSupplier(r.supplier),
      point: toPoint(r.stockPoint),
      receipt: r.receipt,
      events: events.map((e) => ({ id: e.id, action: e.action, user: u(e.userId), comment: e.comment, data: e.data, createdAt: e.createdAt })),
    };
  }

  private where(f: SupplierReturnListFilter, withStatuses = true): Prisma.SupplierReturnWhereInput {
    const and: Prisma.SupplierReturnWhereInput[] = [{ organizationId: f.organizationId, stockPointId: { in: f.scopeIds } }];
    if (withStatuses && f.statuses) and.push({ status: { in: f.statuses as DbStatus[] } });
    if (f.supplierId) and.push({ supplierId: f.supplierId });
    if (f.stockPointId) and.push({ stockPointId: f.stockPointId });
    if (f.reason) and.push({ reason: f.reason });
    if (f.from) and.push({ createdAt: { gte: f.from } });
    if (f.to) and.push({ createdAt: { lt: f.to } });
    if (f.search) {
      const s = f.search.trim();
      and.push({
        OR: [
          { number: { contains: s, mode: 'insensitive' } },
          { notes: { contains: s, mode: 'insensitive' } },
          { supplier: { name: { contains: s, mode: 'insensitive' } } },
          { receipt: { number: { contains: s, mode: 'insensitive' } } },
          { lines: { some: { OR: [{ lotNumber: { contains: s, mode: 'insensitive' } }, { product: { OR: [{ name: { contains: s, mode: 'insensitive' } }, { sku: { contains: s, mode: 'insensitive' } }] } }] } } },
        ],
      });
    }
    return { AND: and };
  }

  async list(f: SupplierReturnListFilter): Promise<{ items: SupplierReturnListRow[]; total: number }> {
    if (!f.scopeIds.length) return { items: [], total: 0 };
    const where = this.where(f);
    const [rows, total] = await Promise.all([
      this.prisma.supplierReturn.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: (f.page - 1) * f.pageSize,
        take: f.pageSize,
        include: {
          supplier: { select: { id: true, code: true, name: true } },
          stockPoint: { select: { id: true, name: true, businessUnit: { select: { name: true } } } },
          receipt: { select: { id: true, number: true } },
          lines: { select: { quantity: true, unitCost: true } },
        },
      }),
      this.prisma.supplierReturn.count({ where }),
    ]);
    const users = new Map(
      (await this.prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.createdById))] } }, select: { id: true, name: true } })).map((u) => [u.id, u]),
    );
    return {
      total,
      items: rows.map((r) => {
        const totalQty = round(r.lines.reduce((s, l) => s + num(l.quantity), 0));
        const value = r2(r.lines.reduce((s, l) => s + num(l.quantity) * num(l.unitCost), 0));
        return {
          id: r.id,
          number: r.number,
          status: r.status,
          reason: r.reason,
          resolution: r.resolution,
          createdById: r.createdById,
          businessUnitId: r.businessUnitId,
          stockPoint: { id: r.stockPoint.id, name: r.stockPoint.name, businessUnitName: r.stockPoint.businessUnit.name },
          supplier: r.supplier,
          receipt: r.receipt,
          createdBy: users.get(r.createdById) ?? { id: r.createdById, name: '—' },
          createdAt: r.createdAt,
          submittedAt: r.submittedAt,
          shippedAt: r.shippedAt,
          lineCount: r.lines.length,
          totalQty,
          totalValue: r.status === 'DRAFT' ? value : num(r.totalValue) || value,
        };
      }),
    };
  }

  async statusCounts(f: SupplierReturnListFilter): Promise<Partial<Record<SupplierReturnStatus, number>>> {
    if (!f.scopeIds.length) return {};
    const rows = await this.prisma.supplierReturn.groupBy({ by: ['status'], where: this.where(f, false), _count: { _all: true } });
    return Object.fromEntries(rows.map((r) => [r.status, r._count._all]));
  }

  async kpis(f: SupplierReturnListFilter) {
    if (!f.scopeIds.length) return { awaitingResolution: 0, shippedThisMonth: 0, valueThisMonth: 0 };
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const scope: Prisma.SupplierReturnWhereInput = {
      organizationId: f.organizationId,
      stockPointId: f.stockPointId ? f.stockPointId : { in: f.scopeIds },
    };
    const [awaitingResolution, month] = await Promise.all([
      this.prisma.supplierReturn.count({ where: { ...scope, status: 'SHIPPED', resolution: null } }),
      this.prisma.supplierReturn.aggregate({
        where: { ...scope, status: 'SHIPPED', shippedAt: { gte: monthStart } },
        _count: { _all: true },
        _sum: { totalValue: true },
      }),
    ]);
    return { awaitingResolution, shippedThisMonth: month._count._all, valueThisMonth: num(month._sum.totalValue) };
  }

  // ─── Devolução a fornecedor: escrita ───────────────────────────────────────

  async create(organizationId: string, actorId: string, header: ReturnHeaderData, lines: ReturnLineData[], totalValue: number): Promise<string> {
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.supplierReturn.create({
        data: {
          organizationId,
          createdById: actorId,
          status: 'DRAFT',
          totalValue,
          ...header,
          lines: { create: lines.map((l, i) => ({ ...l, lineNo: i + 1 })) },
        },
      });
      await recordEvent(tx, { organizationId, documentType: DOC, documentId: created.id, action: 'CREATED', userId: actorId, data: { lines: lines.length, totalValue } });
      return created.id;
    });
  }

  async update(organizationId: string, id: string, actorId: string, header: ReturnHeaderData, lines: ReturnLineData[], totalValue: number): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.supplierReturn.updateMany({ where: { id, organizationId, status: 'DRAFT' }, data: { ...header, totalValue } });
      if (count !== 1) throw new ReturnChangedError();
      await tx.supplierReturnLine.deleteMany({ where: { returnId: id } });
      await tx.supplierReturnLine.createMany({ data: lines.map((l, i) => ({ ...l, lineNo: i + 1, returnId: id })) });
      await recordEvent(tx, { organizationId, documentType: DOC, documentId: id, action: 'UPDATED', userId: actorId, data: { lines: lines.length, totalValue } });
    });
  }

  /** Passos 4–5 — atribui o nº DEV-<UN>-<ANO>-<SEQ> e decide se aguarda aprovação. */
  async submit(cmd: SubmitReturnCommand): Promise<string> {
    const r = cmd.ret;
    return this.prisma.$transaction(async (tx) => {
      const number =
        r.number ??
        (await nextDocumentNumber(tx, {
          organizationId: r.organizationId,
          businessUnitId: cmd.point.businessUnitId,
          businessUnitCode: cmd.point.businessUnitCode,
          docType: 'DEV',
        }));
      const now = new Date();
      const { count } = await tx.supplierReturn.updateMany({
        where: { id: r.id, organizationId: r.organizationId, status: 'DRAFT' },
        data: {
          number,
          status: cmd.status,
          totalValue: cmd.totalValue,
          submittedAt: now,
          approvedAt: cmd.status === 'APPROVED' ? now : null,
          approvedById: null,
        },
      });
      if (count !== 1) throw new ReturnChangedError();
      await recordEvent(tx, {
        organizationId: r.organizationId,
        documentType: DOC,
        documentId: r.id,
        action: 'SUBMITTED',
        userId: cmd.actorId,
        data: { number, totalValue: cmd.totalValue, approvalLimit: cmd.point.returnApprovalLimit },
      });
      await recordEvent(tx, {
        organizationId: r.organizationId,
        documentType: DOC,
        documentId: r.id,
        action: cmd.status === 'APPROVED' ? 'AUTO_APPROVED' : 'APPROVAL_REQUESTED',
        userId: cmd.status === 'APPROVED' ? null : cmd.actorId,
        comment:
          cmd.status === 'APPROVED'
            ? `Valor dentro do limite da UN (${cmd.point.currency} ${cmd.point.returnApprovalLimit}): segue para expedição`
            : `Valor acima do limite da UN (${cmd.point.currency} ${cmd.point.returnApprovalLimit}): aguarda aprovação do Administrador da UN`,
      });
      return number;
    });
  }

  async approve(organizationId: string, id: string, actorId: string, comment: string | null): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.supplierReturn.updateMany({
        where: { id, organizationId, status: 'PENDING_APPROVAL' },
        data: { status: 'APPROVED', approvedById: actorId, approvedAt: new Date() },
      });
      if (count !== 1) throw new ReturnChangedError();
      await recordEvent(tx, { organizationId, documentType: DOC, documentId: id, action: 'APPROVED', userId: actorId, comment });
    });
  }

  async reject(organizationId: string, id: string, actorId: string, reason: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.supplierReturn.updateMany({
        where: { id, organizationId, status: 'PENDING_APPROVAL' },
        data: { status: 'REJECTED', rejectedById: actorId, rejectedAt: new Date(), rejectionReason: reason },
      });
      if (count !== 1) throw new ReturnChangedError();
      await recordEvent(tx, { organizationId, documentType: DOC, documentId: id, action: 'REJECTED', userId: actorId, comment: reason });
    });
  }

  /** Passo 6 — saída "Devolução a Fornecedor" (uma transação; stock nunca negativo). */
  async ship(r: SupplierReturnState, actorId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.supplierReturn.updateMany({
        where: { id: r.id, organizationId: r.organizationId, status: 'APPROVED' },
        data: { status: 'SHIPPED', shippedById: actorId, shippedAt: new Date() },
      });
      if (count !== 1) throw new ReturnChangedError();

      // Disponível (físico − reservado) com as linhas de saldo bloqueadas: não consome stock reservado por remessas.
      const keys = r.lines.map((l) => ({ stockPointId: r.stockPointId, productId: l.productId }));
      const balances = await StockLedger.lock(tx, r.organizationId, keys);
      const totals = new Map<string, number>();
      for (const l of r.lines) totals.set(l.productId, round((totals.get(l.productId) ?? 0) + l.quantity));
      const shortfalls: StockShortfall[] = [];
      for (const [productId, qty] of totals) {
        const b = balances.get(`${r.stockPointId}|${productId}`);
        const available = b ? round(b.quantity - b.reserved) : 0;
        if (qty > available + 1e-9) shortfalls.push({ stockPointId: r.stockPointId, productId, requested: qty, available: Math.max(available, 0) });
      }
      if (shortfalls.length) throw new InsufficientStockError(shortfalls);

      const movements: MovementInput[] = r.lines.map((l) => ({
        organizationId: r.organizationId,
        stockPointId: r.stockPointId,
        productId: l.productId,
        type: 'SUPPLIER_RETURN',
        direction: 'OUT',
        quantity: l.quantity,
        unitCost: l.unitCost,
        documentType: DOC,
        documentId: r.id,
        documentNumber: r.number ?? '',
        userId: actorId,
        lot: l.lotNumber && l.expiryDate ? { lotNumber: l.lotNumber, expiryDate: l.expiryDate } : null,
      }));
      await StockLedger.move(tx, movements);
      await recordEvent(tx, {
        organizationId: r.organizationId,
        documentType: DOC,
        documentId: r.id,
        action: 'SHIPPED',
        userId: actorId,
        data: { lines: r.lines.length, quantity: round(r.lines.reduce((s, l) => s + l.quantity, 0)), totalValue: r.totalValue },
      });
    });
  }

  async cancel(organizationId: string, id: string, from: SupplierReturnStatus, actorId: string, reason: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.supplierReturn.updateMany({
        where: { id, organizationId, status: from },
        data: { status: 'CANCELLED', cancelledById: actorId, cancelledAt: new Date(), cancellationReason: reason },
      });
      if (count !== 1) throw new ReturnChangedError();
      await recordEvent(tx, { organizationId, documentType: DOC, documentId: id, action: 'CANCELLED', userId: actorId, comment: reason, data: { previousStatus: from } });
    });
  }

  async resolve(organizationId: string, id: string, actorId: string, resolution: SupplierReturnResolution, note: string | null): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.supplierReturn.updateMany({
        where: { id, organizationId, status: 'SHIPPED' },
        data: { resolution, resolutionNote: note, resolvedById: actorId, resolvedAt: new Date() },
      });
      if (count !== 1) throw new ReturnChangedError();
      await recordEvent(tx, { organizationId, documentType: DOC, documentId: id, action: 'RESOLVED', userId: actorId, comment: note, data: { resolution } });
    });
  }

  async recordPrint(organizationId: string, id: string, actorId: string): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.supplierReturn.update({ where: { id, organizationId }, data: { printCount: { increment: 1 } }, select: { printCount: true } });
      await recordEvent(tx, {
        organizationId,
        documentType: DOC,
        documentId: id,
        action: r.printCount > 1 ? 'NOTE_REPRINTED' : 'NOTE_PRINTED',
        userId: actorId,
        data: { count: r.printCount },
      });
      return r.printCount;
    });
  }

  // ─── Retorno ao ponto de origem ────────────────────────────────────────────

  async transferSource(organizationId: string, id: string): Promise<TransferSource | null> {
    const t = await this.prisma.transfer.findFirst({
      where: { id, organizationId },
      include: { lines: { include: { lots: true }, orderBy: { lineNo: 'asc' } } },
    });
    if (!t) return null;
    const received: TransferSource['received'] = [];
    for (const l of t.lines) {
      const unitCost = numOrNull(l.unitCost);
      if (l.lots.length) {
        for (const lot of l.lots) {
          received.push({ productId: l.productId, lotNumber: lot.lotNumber, expiryDate: lot.expiryDate, receivedQty: num(lot.receivedQty), unitCost });
        }
      } else {
        received.push({ productId: l.productId, lotNumber: null, expiryDate: null, receivedQty: num(l.receivedQty), unitCost });
      }
    }
    return {
      id: t.id,
      organizationId: t.organizationId,
      number: t.number,
      status: t.status,
      type: t.type,
      originStockPointId: t.originStockPointId,
      destinationStockPointId: t.destinationStockPointId,
      originBusinessUnitId: t.originBusinessUnitId,
      destinationBusinessUnitId: t.destinationBusinessUnitId,
      receivedAt: t.receivedAt,
      received: received.filter((r) => r.receivedQty > 0),
    };
  }

  async previousTransferReturns(organizationId: string, parentTransferId: string): Promise<PreviousTransferReturn[]> {
    const rows = await this.prisma.transfer.findMany({
      where: { organizationId, parentTransferId, type: 'RETURN' },
      orderBy: { createdAt: 'asc' },
      include: { lines: { select: { productId: true, lotNumber: true, requestedQty: true, approvedQty: true, shippedQty: true } } },
    });
    return rows.map((t) => ({
      id: t.id,
      number: t.number,
      status: t.status,
      returnReason: t.returnReason,
      // Os cancelados/rejeitados ficam na lista (histórico) mas não contam para o limite.
      lines: (COUNTING_TRANSFER_STATUSES as readonly string[]).includes(t.status)
        ? t.lines.map((l) => ({
            productId: l.productId,
            lotNumber: l.lotNumber,
            // Quantidade efetiva: expedida, senão aprovada, senão pedida.
            quantity: num(l.shippedQty ?? l.approvedQty ?? l.requestedQty),
          }))
        : [],
    }));
  }

  /**
   * Retorno 2 — remessa do tipo Retorno, do ponto que devolve para a origem da remessa
   * original. Aprovada de imediato (com reserva) ou submetida para o circuito normal.
   */
  async createTransferReturn(cmd: CreateTransferReturnCommand): Promise<{ id: string; number: string; status: 'APPROVED' | 'SUBMITTED' }> {
    const s = cmd.source;
    return this.prisma.$transaction(async (tx) => {
      const number = await nextDocumentNumber(tx, {
        organizationId: cmd.organizationId,
        businessUnitId: cmd.returning.businessUnitId,
        businessUnitCode: cmd.returning.businessUnitCode,
        docType: 'REM',
      });
      const now = new Date();
      const status = cmd.autoApprove ? ('APPROVED' as const) : ('SUBMITTED' as const);
      const created = await tx.transfer.create({
        data: {
          organizationId: cmd.organizationId,
          number,
          type: 'RETURN',
          status,
          originStockPointId: s.destinationStockPointId,
          destinationStockPointId: s.originStockPointId,
          originBusinessUnitId: s.destinationBusinessUnitId,
          destinationBusinessUnitId: s.originBusinessUnitId,
          createdById: cmd.actorId,
          submittedAt: now,
          approvedById: cmd.autoApprove ? cmd.actorId : null,
          approvedAt: cmd.autoApprove ? now : null,
          // A aceitação do destino fica implícita: o retorno volta ao próprio ponto que enviou.
          requiresDestinationApproval: false,
          parentTransferId: s.id,
          returnReason: cmd.reason,
          notes: cmd.notes,
          lines: {
            create: cmd.lines.map((l, i) => ({
              lineNo: i + 1,
              productId: l.productId,
              lotNumber: l.lotNumber,
              requestedQty: l.quantity,
              approvedQty: cmd.autoApprove ? l.quantity : null,
            })),
          },
        },
      });
      if (cmd.autoApprove) {
        await StockLedger.reserve(
          tx,
          cmd.organizationId,
          cmd.lines.map((l) => ({ stockPointId: s.destinationStockPointId, productId: l.productId, quantity: l.quantity })),
        );
      }
      await recordEvent(tx, {
        organizationId: cmd.organizationId,
        documentType: 'TRANSFER',
        documentId: created.id,
        action: 'CREATED_AS_RETURN',
        userId: cmd.actorId,
        comment: cmd.notes,
        data: { parentId: s.id, parentNumber: s.number, reason: cmd.reason, lines: cmd.lines.length },
      });
      await recordEvent(tx, {
        organizationId: cmd.organizationId,
        documentType: 'TRANSFER',
        documentId: created.id,
        action: cmd.autoApprove ? 'AUTO_APPROVED' : 'SUBMITTED',
        userId: cmd.autoApprove ? null : cmd.actorId,
        comment: cmd.autoApprove ? `Retorno à origem (${REASON_TEXT[cmd.reason]}): dispensa aprovação por definição da UN` : null,
        data: { number },
      });
      return { id: created.id, number, status };
    });
  }
}

const REASON_TEXT: Record<TransferReturnReason, string> = {
  DAMAGED: 'Danificado',
  WRONG_SHIPMENT: 'Enviado por engano',
  REFUSED: 'Recusado',
  OTHER: 'Outro',
};
