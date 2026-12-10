import { Injectable } from '@nestjs/common';
import { Prisma, SupplierReceiptStatus } from '@prisma/client';
import { DomainError } from '@/shared/domain/errors/domain.error';
import { PrismaService } from '@/shared/infrastructure/database/prisma.service';
import { MovementInput, StockLedger, nextDocumentNumber, recordEvent, round } from '@/shared/infrastructure/stock/stock-ledger';
import { ReceiptStatus } from '../domain/receipt-policy';
import {
  ConfirmCommand,
  ISupplierReceiptRepository,
  ReceiptDetailData,
  ReceiptHeaderData,
  ReceiptLineData,
  ReceiptListFilter,
  ReceiptListRow,
  ReceiptPoint,
  ReceiptProduct,
  ReceiptState,
} from '../domain/receipt-repository.interface';

const DOC = 'SUPPLIER_RECEIPT' as const;
const num = (d: Prisma.Decimal | number | null | undefined) => (d === null || d === undefined ? 0 : Number(d));
const numOrNull = (d: Prisma.Decimal | null | undefined) => (d === null || d === undefined ? null : Number(d));

class ReceiptChangedError extends DomainError {
  constructor() {
    super('A receção foi alterada por outro utilizador. Atualize a página e tente novamente.', 'RECEIPT_CHANGED', 409);
  }
}

const POINT_SELECT = {
  id: true,
  name: true,
  status: true,
  canReceiveFromSuppliers: true,
  businessUnit: { select: { id: true, code: true, name: true, costVarianceAlertPct: true, minShelfLifeDays: true } },
} satisfies Prisma.StockPointSelect;

function toPoint(p: Prisma.StockPointGetPayload<{ select: typeof POINT_SELECT }>): ReceiptPoint {
  return {
    id: p.id,
    name: p.name,
    active: p.status === 'ACTIVE',
    canReceiveFromSuppliers: p.canReceiveFromSuppliers,
    businessUnitId: p.businessUnit.id,
    businessUnitCode: p.businessUnit.code,
    businessUnitName: p.businessUnit.name,
    costVarianceAlertPct: p.businessUnit.costVarianceAlertPct,
    minShelfLifeDays: p.businessUnit.minShelfLifeDays,
  };
}

type ReceiptRecord = Prisma.SupplierReceiptGetPayload<{ include: { lines: true } }>;

function toState(r: ReceiptRecord): ReceiptState {
  return {
    id: r.id,
    organizationId: r.organizationId,
    number: r.number,
    status: r.status,
    createdById: r.createdById,
    stockPointId: r.stockPointId,
    businessUnitId: r.businessUnitId,
    supplierId: r.supplierId,
    documentType: r.documentType,
    documentNumber: r.documentNumber,
    documentDate: r.documentDate,
    expectedDate: r.expectedDate,
    receivedDate: r.receivedDate,
    orderNumber: r.orderNumber,
    updateCostPrice: r.updateCostPrice,
    notes: r.notes,
    lines: [...r.lines]
      .sort((a, b) => a.lineNo - b.lineNo)
      .map((l) => ({
        id: l.id,
        lineNo: l.lineNo,
        productId: l.productId,
        expectedQty: numOrNull(l.expectedQty),
        quantity: num(l.quantity),
        rejectedQty: num(l.rejectedQty),
        unitCost: num(l.unitCost),
        lotNumber: l.lotNumber,
        expiryDate: l.expiryDate,
        notes: l.notes,
      })),
  };
}

@Injectable()
export class SupplierReceiptPrismaRepository implements ISupplierReceiptRepository {
  constructor(private readonly prisma: PrismaService) {}

  async point(organizationId: string, id: string): Promise<ReceiptPoint | null> {
    const p = await this.prisma.stockPoint.findFirst({ where: { id, organizationId }, select: POINT_SELECT });
    return p ? toPoint(p) : null;
  }

  async supplier(organizationId: string, id: string) {
    const s = await this.prisma.supplier.findFirst({ where: { id, organizationId }, select: { id: true, name: true, status: true } });
    return s ? { id: s.id, name: s.name, active: s.status === 'ACTIVE' } : null;
  }

  async products(organizationId: string, ids: string[]): Promise<ReceiptProduct[]> {
    if (!ids.length) return [];
    const rows = await this.prisma.product.findMany({
      where: { organizationId, id: { in: [...new Set(ids)] } },
      select: {
        id: true,
        sku: true,
        name: true,
        status: true,
        tracksExpiry: true,
        costPrice: true,
        unitOfMeasure: { select: { code: true } },
        packagings: { select: { name: true, factor: true } },
      },
    });
    return rows.map((p) => ({
      id: p.id,
      sku: p.sku,
      name: p.name,
      active: p.status === 'ACTIVE',
      tracksExpiry: p.tracksExpiry,
      costPrice: num(p.costPrice),
      unitCode: p.unitOfMeasure.code,
      packagings: p.packagings.map((k) => ({ name: k.name, factor: num(k.factor) })),
    }));
  }

  async find(organizationId: string, id: string): Promise<ReceiptState | null> {
    const r = await this.prisma.supplierReceipt.findFirst({ where: { id, organizationId }, include: { lines: true } });
    return r ? toState(r) : null;
  }

  async detail(organizationId: string, id: string): Promise<ReceiptDetailData | null> {
    const r = await this.prisma.supplierReceipt.findFirst({
      where: { id, organizationId },
      include: { lines: true, supplier: true, stockPoint: { select: POINT_SELECT } },
    });
    if (!r) return null;
    const [events, parent, children] = await Promise.all([
      this.prisma.documentEvent.findMany({ where: { organizationId, documentType: DOC, documentId: id }, orderBy: { createdAt: 'asc' } }),
      r.parentReceiptId ? this.prisma.supplierReceipt.findUnique({ where: { id: r.parentReceiptId }, select: { id: true, number: true } }) : null,
      this.prisma.supplierReceipt.findMany({ where: { parentReceiptId: id }, select: { id: true, number: true, status: true } }),
    ]);
    const userIds = [r.createdById, r.confirmedById, r.cancelledById, r.voidedById, ...events.map((e) => e.userId)].filter((x): x is string => !!x);
    const users = new Map(
      (await this.prisma.user.findMany({ where: { id: { in: [...new Set(userIds)] } }, select: { id: true, name: true } })).map((u) => [u.id, u]),
    );
    const u = (uid: string | null) => (uid ? (users.get(uid) ?? null) : null);
    return {
      receipt: {
        ...toState(r),
        createdAt: r.createdAt,
        approvalRequestedAt: r.approvalRequestedAt,
        confirmedAt: r.confirmedAt,
        cancelledAt: r.cancelledAt,
        cancellationReason: r.cancellationReason,
        voidedAt: r.voidedAt,
        voidReason: r.voidReason,
        parentReceipt: parent,
        users: { createdBy: u(r.createdById), confirmedBy: u(r.confirmedById), cancelledBy: u(r.cancelledById), voidedBy: u(r.voidedById) },
      },
      supplier: { id: r.supplier.id, code: r.supplier.code, name: r.supplier.name, nif: r.supplier.nif, status: r.supplier.status },
      point: toPoint(r.stockPoint),
      events: events.map((e) => ({ id: e.id, action: e.action, user: u(e.userId), comment: e.comment, data: e.data, createdAt: e.createdAt })),
      children: children.map((c) => ({ id: c.id, number: c.number, status: c.status })),
    };
  }

  private where(f: ReceiptListFilter, withStatuses = true): Prisma.SupplierReceiptWhereInput {
    const and: Prisma.SupplierReceiptWhereInput[] = [{ organizationId: f.organizationId, stockPointId: { in: f.scopeIds } }];
    if (withStatuses && f.statuses) and.push({ status: { in: f.statuses as SupplierReceiptStatus[] } });
    if (f.supplierId) and.push({ supplierId: f.supplierId });
    if (f.stockPointId) and.push({ stockPointId: f.stockPointId });
    if (f.from) and.push({ createdAt: { gte: f.from } });
    if (f.to) and.push({ createdAt: { lt: f.to } });
    if (f.search) {
      const s = f.search.trim();
      and.push({
        OR: [
          { number: { contains: s, mode: 'insensitive' } },
          { documentNumber: { contains: s, mode: 'insensitive' } },
          { orderNumber: { contains: s, mode: 'insensitive' } },
          { supplier: { name: { contains: s, mode: 'insensitive' } } },
          { lines: { some: { product: { OR: [{ name: { contains: s, mode: 'insensitive' } }, { sku: { contains: s, mode: 'insensitive' } }] } } } },
        ],
      });
    }
    return { AND: and };
  }

  async list(f: ReceiptListFilter): Promise<{ items: ReceiptListRow[]; total: number }> {
    if (!f.scopeIds.length) return { items: [], total: 0 };
    const where = this.where(f);
    const [rows, total] = await Promise.all([
      this.prisma.supplierReceipt.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: (f.page - 1) * f.pageSize,
        take: f.pageSize,
        include: {
          supplier: { select: { id: true, code: true, name: true } },
          stockPoint: { select: { id: true, name: true, businessUnit: { select: { name: true } } } },
          lines: { select: { quantity: true, expectedQty: true, unitCost: true } },
        },
      }),
      this.prisma.supplierReceipt.count({ where }),
    ]);
    return {
      total,
      items: rows.map((r) => {
        let totalQty = 0;
        let totalValue = 0;
        for (const l of r.lines) {
          const q = r.status === 'EXPECTED' ? num(l.expectedQty ?? l.quantity) : num(l.quantity);
          totalQty += q;
          totalValue += q * num(l.unitCost);
        }
        return {
          id: r.id,
          number: r.number,
          status: r.status,
          createdById: r.createdById,
          businessUnitId: r.businessUnitId,
          stockPoint: { id: r.stockPoint.id, name: r.stockPoint.name, businessUnitName: r.stockPoint.businessUnit.name },
          supplier: r.supplier,
          documentType: r.documentType,
          documentNumber: r.documentNumber,
          expectedDate: r.expectedDate,
          receivedDate: r.receivedDate,
          confirmedAt: r.confirmedAt,
          createdAt: r.createdAt,
          lineCount: r.lines.length,
          totalQty: round(totalQty),
          totalValue: Math.round(totalValue * 100) / 100,
        };
      }),
    };
  }

  async statusCounts(f: ReceiptListFilter): Promise<Partial<Record<ReceiptStatus, number>>> {
    if (!f.scopeIds.length) return {};
    const rows = await this.prisma.supplierReceipt.groupBy({ by: ['status'], where: this.where(f, false), _count: { _all: true } });
    return Object.fromEntries(rows.map((r) => [r.status, r._count._all]));
  }

  async duplicates(organizationId: string, supplierId: string, documentNumber: string, excludeId?: string) {
    const rows = await this.prisma.supplierReceipt.findMany({
      where: {
        organizationId,
        supplierId,
        documentNumber: { equals: documentNumber.trim(), mode: 'insensitive' },
        status: { notIn: ['CANCELLED', 'VOIDED'] },
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
      select: { id: true, number: true, status: true },
    });
    return rows;
  }

  async create(organizationId: string, actorId: string, status: ReceiptStatus, header: ReceiptHeaderData, lines: ReceiptLineData[]): Promise<string> {
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.supplierReceipt.create({
        data: {
          organizationId,
          createdById: actorId,
          status,
          ...header,
          lines: { create: lines.map((l, i) => ({ ...l, lineNo: i + 1 })) },
        },
      });
      if (status === 'EXPECTED') {
        // A1.2 — previstas contam como "A Receber": garante a linha de saldo no destino.
        await StockLedger.ensureBalances(tx, organizationId, lines.map((l) => ({ stockPointId: header.stockPointId, productId: l.productId })));
      }
      await recordEvent(tx, { organizationId, documentType: DOC, documentId: created.id, action: status === 'EXPECTED' ? 'EXPECTED_CREATED' : 'CREATED', userId: actorId, data: { lines: lines.length } });
      return created.id;
    });
  }

  async update(organizationId: string, id: string, actorId: string, from: ReceiptStatus[], status: ReceiptStatus, header: ReceiptHeaderData, lines: ReceiptLineData[]): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.supplierReceipt.updateMany({
        where: { id, organizationId, status: { in: from } },
        data: { ...header, status },
      });
      if (count !== 1) throw new ReceiptChangedError();
      await tx.supplierReceiptLine.deleteMany({ where: { receiptId: id } });
      await tx.supplierReceiptLine.createMany({ data: lines.map((l, i) => ({ ...l, lineNo: i + 1, receiptId: id })) });
      if (status === 'EXPECTED') {
        await StockLedger.ensureBalances(tx, organizationId, lines.map((l) => ({ stockPointId: header.stockPointId, productId: l.productId })));
      }
      await recordEvent(tx, { organizationId, documentType: DOC, documentId: id, action: 'UPDATED', userId: actorId, data: { status, lines: lines.length } });
    });
  }

  async requestApproval(organizationId: string, id: string, actorId: string, reasons: string[]): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.supplierReceipt.updateMany({
        where: { id, organizationId, status: { in: ['EXPECTED', 'IN_PROGRESS'] } },
        data: { status: 'PENDING_APPROVAL', approvalRequestedAt: new Date() },
      });
      if (count !== 1) throw new ReceiptChangedError();
      await recordEvent(tx, { organizationId, documentType: DOC, documentId: id, action: 'APPROVAL_REQUESTED', userId: actorId, comment: reasons.join(' · ') });
    });
  }

  async confirm(cmd: ConfirmCommand): Promise<{ number: string; remainderId: string | null }> {
    const r = cmd.receipt;
    return this.prisma.$transaction(async (tx) => {
      const number = await nextDocumentNumber(tx, {
        organizationId: r.organizationId,
        businessUnitId: cmd.point.businessUnitId,
        businessUnitCode: cmd.point.businessUnitCode,
        docType: 'REC',
      });
      const now = new Date();
      const { count } = await tx.supplierReceipt.updateMany({
        where: { id: r.id, organizationId: r.organizationId, status: { in: ['EXPECTED', 'IN_PROGRESS', 'PENDING_APPROVAL'] } },
        data: {
          number,
          status: 'CONFIRMED',
          confirmedById: cmd.actorId,
          confirmedAt: now,
          receivedDate: r.receivedDate ?? now,
        },
      });
      if (count !== 1) throw new ReceiptChangedError();

      const movements: MovementInput[] = r.lines
        .filter((l) => l.quantity > 0)
        .map((l) => ({
          organizationId: r.organizationId,
          stockPointId: r.stockPointId,
          productId: l.productId,
          type: 'SUPPLIER_RECEIPT',
          direction: 'IN',
          quantity: l.quantity,
          unitCost: l.unitCost,
          documentType: DOC,
          documentId: r.id,
          documentNumber: number,
          userId: cmd.actorId,
          lot: l.lotNumber && l.expiryDate ? { lotNumber: l.lotNumber, expiryDate: l.expiryDate } : null,
        }));
      await StockLedger.move(tx, movements);

      for (const c of cmd.costUpdates) {
        await tx.product.update({ where: { id: c.productId }, data: { costPrice: c.newCost } });
        await tx.productCostHistory.create({ data: { productId: c.productId, oldCost: c.oldCost, newCost: c.newCost, changedById: cmd.actorId } });
      }

      let remainderId: string | null = null;
      if (cmd.remainder.length) {
        const created = await tx.supplierReceipt.create({
          data: {
            organizationId: r.organizationId,
            businessUnitId: r.businessUnitId,
            stockPointId: r.stockPointId,
            supplierId: r.supplierId,
            status: 'EXPECTED',
            orderNumber: r.orderNumber,
            expectedDate: r.expectedDate,
            updateCostPrice: r.updateCostPrice,
            parentReceiptId: r.id,
            createdById: cmd.actorId,
            notes: `Saldo pendente da receção ${number}`,
            lines: {
              create: cmd.remainder.map((x, i) => ({ lineNo: i + 1, productId: x.productId, expectedQty: x.expectedQty, quantity: 0, unitCost: x.unitCost })),
            },
          },
        });
        remainderId = created.id;
        await recordEvent(tx, { organizationId: r.organizationId, documentType: DOC, documentId: created.id, action: 'CREATED_FROM_REMAINDER', userId: cmd.actorId, data: { parentId: r.id, parentNumber: number } });
      }

      await recordEvent(tx, {
        organizationId: r.organizationId,
        documentType: DOC,
        documentId: r.id,
        action: 'CONFIRMED',
        userId: cmd.actorId,
        data: { number, costUpdates: cmd.costUpdates, remainderId },
      });
      return { number, remainderId };
    });
  }

  async cancel(organizationId: string, id: string, from: ReceiptStatus, actorId: string, reason: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.supplierReceipt.updateMany({
        where: { id, organizationId, status: from },
        data: { status: 'CANCELLED', cancelledById: actorId, cancelledAt: new Date(), cancellationReason: reason },
      });
      if (count !== 1) throw new ReceiptChangedError();
      await recordEvent(tx, { organizationId, documentType: DOC, documentId: id, action: 'CANCELLED', userId: actorId, comment: reason });
    });
  }

  async void(r: ReceiptState, actorId: string, reason: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.supplierReceipt.updateMany({
        where: { id: r.id, organizationId: r.organizationId, status: 'CONFIRMED' },
        data: { status: 'VOIDED', voidedById: actorId, voidedAt: new Date(), voidReason: reason },
      });
      if (count !== 1) throw new ReceiptChangedError();
      // A5 — estorno: saídas pela quantidade que entrou; falha se o stock atual não o suportar.
      await StockLedger.move(
        tx,
        r.lines
          .filter((l) => l.quantity > 0)
          .map((l) => ({
            organizationId: r.organizationId,
            stockPointId: r.stockPointId,
            productId: l.productId,
            type: 'REVERSAL' as const,
            direction: 'OUT' as const,
            quantity: l.quantity,
            unitCost: l.unitCost,
            documentType: DOC,
            documentId: r.id,
            documentNumber: r.number ?? '',
            userId: actorId,
            lot: l.lotNumber && l.expiryDate ? { lotNumber: l.lotNumber, expiryDate: l.expiryDate } : null,
            notes: `Anulação: ${reason}`,
          })),
      );
      await recordEvent(tx, { organizationId: r.organizationId, documentType: DOC, documentId: r.id, action: 'VOIDED', userId: actorId, comment: reason });
    });
  }
}
