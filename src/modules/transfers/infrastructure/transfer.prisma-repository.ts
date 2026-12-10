import { Injectable } from '@nestjs/common';
import { Prisma, TransferStatus as DbTransferStatus } from '@prisma/client';
import { PrismaService } from '@/shared/infrastructure/database/prisma.service';
import { RequisitionTransferHooks } from '@/modules/requisitions/infrastructure/requisition-transfer-hooks';
import {
  MovementInput,
  StockLedger,
  Tx,
  nextDocumentNumber,
  recordEvent,
  round,
} from '@/shared/infrastructure/stock/stock-ledger';
import { TransferStatus, TransferType } from '../domain/transfer-policy';
import { TransferChangedError } from '../domain/transfer.errors';
import { LotStock } from '../domain/transfer-stock-rules';
import {
  ApproveCommand,
  DiscrepancyState,
  DraftInput,
  ITransferRepository,
  PointInfo,
  ProductCandidate,
  ProductInfo,
  ReceiveCommand,
  RefuseCommand,
  ResolveCommand,
  ShipCommand,
  ShippedSummary,
  StockSnapshot,
  SubmitCommand,
  TransferDetailData,
  TransferHeader,
  TransferListFilter,
  TransferListRow,
  UserRef,
} from '../domain/transfer-repository.interface';

const DOC = 'TRANSFER' as const;
const num = (d: Prisma.Decimal | number | null | undefined): number => (d === null || d === undefined ? 0 : Number(d));
const numOrNull = (d: Prisma.Decimal | null | undefined): number | null => (d === null || d === undefined ? null : Number(d));

const POINT_SELECT = {
  id: true,
  code: true,
  name: true,
  status: true,
  address: true,
  phone: true,
  canSendTransfers: true,
  canReceiveTransfers: true,
  businessUnit: {
    select: {
      id: true,
      code: true,
      name: true,
      nif: true,
      address: true,
      status: true,
      requiresInternalTransferApproval: true,
      allowSelfApproval: true,
      blindReceiving: true,
      transitAlertDays: true,
    },
  },
} satisfies Prisma.StockPointSelect;
type PointRecord = Prisma.StockPointGetPayload<{ select: typeof POINT_SELECT }>;

const HEADER_INCLUDE = {
  origin: { select: POINT_SELECT },
  destination: { select: POINT_SELECT },
  lines: { include: { lots: true }, orderBy: { lineNo: 'asc' } },
} satisfies Prisma.TransferInclude;
type HeaderRecord = Prisma.TransferGetPayload<{ include: typeof HEADER_INCLUDE }>;

@Injectable()
export class TransferPrismaRepository implements ITransferRepository {
  constructor(private readonly prisma: PrismaService) {}

  // ─── Leitura ───────────────────────────────────────────────────────────────

  async points(organizationId: string, ids?: string[]): Promise<PointInfo[]> {
    const rows = await this.prisma.stockPoint.findMany({
      where: { organizationId, ...(ids ? { id: { in: ids } } : {}) },
      select: POINT_SELECT,
      orderBy: [{ businessUnit: { name: 'asc' } }, { name: 'asc' }],
    });
    return rows.map(toPointInfo);
  }

  async products(organizationId: string, ids: string[]): Promise<ProductInfo[]> {
    if (!ids.length) return [];
    const rows = await this.prisma.product.findMany({
      where: { organizationId, id: { in: ids } },
      select: { id: true, sku: true, name: true, status: true, tracksExpiry: true, costPrice: true },
    });
    return rows.map((p) => ({
      id: p.id,
      sku: p.sku,
      name: p.name,
      active: p.status === 'ACTIVE',
      tracksExpiry: p.tracksExpiry,
      costPrice: num(p.costPrice),
    }));
  }

  async findHeader(organizationId: string, id: string): Promise<TransferHeader | null> {
    const t = await this.prisma.transfer.findFirst({ where: { id, organizationId }, include: HEADER_INCLUDE });
    return t ? toHeader(t) : null;
  }

  async getDetail(organizationId: string, id: string): Promise<TransferDetailData | null> {
    const t = await this.prisma.transfer.findFirst({
      where: { id, organizationId },
      include: {
        origin: { select: POINT_SELECT },
        destination: { select: POINT_SELECT },
        lines: {
          orderBy: { lineNo: 'asc' },
          include: {
            lots: { orderBy: { expiryDate: 'asc' } },
            product: {
              select: {
                id: true,
                sku: true,
                name: true,
                tracksExpiry: true,
                costPrice: true,
                category: { select: { name: true } },
                unitOfMeasure: { select: { code: true } },
                packagings: { select: { name: true, factor: true } },
              },
            },
          },
        },
        discrepancies: { orderBy: { createdAt: 'asc' } },
        parent: { select: { id: true, number: true } },
        requisition: { select: { id: true, number: true } },
        followUps: { select: { id: true, number: true, type: true, status: true }, orderBy: { createdAt: 'asc' } },
      },
    });
    if (!t) return null;

    const events = await this.prisma.documentEvent.findMany({
      where: { organizationId, documentType: DOC, documentId: id },
      orderBy: { createdAt: 'asc' },
    });
    const followUpIds = t.discrepancies.map((d) => d.followUpTransferId).filter((x): x is string => !!x);
    const followUpTransfers = followUpIds.length
      ? await this.prisma.transfer.findMany({ where: { id: { in: followUpIds } }, select: { id: true, number: true } })
      : [];
    const productNames = new Map(t.lines.map((l) => [l.productId, { sku: l.product.sku, name: l.product.name }]));
    const users = await this.userRefs([
      t.createdById,
      t.approvedById,
      t.destinationApprovedById,
      t.shippedById,
      t.receivedById,
      t.rejectedById,
      t.cancelledById,
      ...events.map((e) => e.userId),
      ...t.discrepancies.map((d) => d.resolvedById),
    ]);
    const u = (id: string | null) => (id ? (users.get(id) ?? null) : null);
    const header = toHeader(t as unknown as HeaderRecord);
    const lineCost = new Map(t.lines.map((l) => [l.id, numOrNull(l.unitCost) ?? num(l.product.costPrice)]));

    return {
      header: {
        ...header,
        number: t.number,
        createdAt: t.createdAt,
        submittedAt: t.submittedAt,
        approvedAt: t.approvedAt,
        destinationApprovedAt: t.destinationApprovedAt,
        receivedAt: t.receivedAt,
        closedAt: t.closedAt,
        rejectedAt: t.rejectedAt,
        cancelledAt: t.cancelledAt,
        expectedShipDate: t.expectedShipDate,
        notes: t.notes,
        rejectionReason: t.rejectionReason,
        cancellationReason: t.cancellationReason,
        volumes: t.volumes,
        transportMode: t.transportMode,
        carrierName: t.carrierName,
        vehiclePlate: t.vehiclePlate,
        driverName: t.driverName,
        receivedVolumes: t.receivedVolumes,
        receivingDraft: t.receivingDraft,
        guidePrintCount: t.guidePrintCount,
        users: {
          createdBy: u(t.createdById),
          approvedBy: u(t.approvedById),
          destinationApprovedBy: u(t.destinationApprovedById),
          shippedBy: u(t.shippedById),
          receivedBy: u(t.receivedById),
          rejectedBy: u(t.rejectedById),
          cancelledBy: u(t.cancelledById),
        },
      },
      origin: toPointDetail(t.origin),
      destination: toPointDetail(t.destination),
      lines: t.lines.map((l) => ({
        ...toLineState(l),
        product: {
          id: l.product.id,
          sku: l.product.sku,
          name: l.product.name,
          categoryName: l.product.category.name,
          unitCode: l.product.unitOfMeasure.code,
          tracksExpiry: l.product.tracksExpiry,
          costPrice: num(l.product.costPrice),
          packagings: l.product.packagings.map((p) => ({ name: p.name, factor: num(p.factor) })),
        },
        notes: l.notes,
        approvalNote: l.approvalNote,
        shipNote: l.shipNote,
        receiveNote: l.receiveNote,
        lots: l.lots.map((lot) => ({
          lotNumber: lot.lotNumber,
          expiryDate: lot.expiryDate,
          shippedQty: num(lot.shippedQty),
          receivedQty: numOrNull(lot.receivedQty),
          damagedQty: numOrNull(lot.damagedQty),
        })),
      })),
      discrepancies: t.discrepancies.map((d) => ({
        ...toDiscrepancy(d, lineCost.get(d.lineId) ?? 0),
        product: productNames.get(d.productId) ?? { sku: '', name: '' },
        resolution: d.resolution,
        responsible: d.responsible,
        comment: d.comment,
        disputeReason: d.disputeReason,
        resolvedBy: u(d.resolvedById),
        resolvedAt: d.resolvedAt,
        createdAt: d.createdAt,
        followUpTransfer: followUpTransfers.find((f) => f.id === d.followUpTransferId) ?? null,
      })),
      events: events.map((e) => ({ id: e.id, action: e.action, user: u(e.userId), comment: e.comment, data: e.data, createdAt: e.createdAt })),
      parent: t.parent,
      requisition: t.requisition,
      returnReason: t.returnReason,
      followUps: t.followUps.map((f) => ({ id: f.id, number: f.number, type: f.type as TransferType, status: f.status as TransferStatus })),
    };
  }

  private where(f: TransferListFilter, withStatuses = true): Prisma.TransferWhereInput {
    const and: Prisma.TransferWhereInput[] = [{ organizationId: f.organizationId }];
    const ids = f.scopeIds;
    if (f.direction === 'SENT') and.push({ originStockPointId: { in: ids } });
    else if (f.direction === 'RECEIVED') and.push({ destinationStockPointId: { in: ids } });
    else and.push({ OR: [{ originStockPointId: { in: ids } }, { destinationStockPointId: { in: ids } }] });

    if (withStatuses && f.statuses) and.push({ status: { in: f.statuses as DbTransferStatus[] } });
    if (f.search) {
      const s = f.search.trim();
      and.push({
        OR: [
          { number: { contains: s, mode: 'insensitive' } },
          { lines: { some: { product: { OR: [{ name: { contains: s, mode: 'insensitive' } }, { sku: { contains: s, mode: 'insensitive' } }] } } } },
        ],
      });
    }
    if (f.from) and.push({ createdAt: { gte: f.from } });
    if (f.to) and.push({ createdAt: { lt: f.to } });
    if (f.originStockPointId) and.push({ originStockPointId: f.originStockPointId });
    if (f.destinationStockPointId) and.push({ destinationStockPointId: f.destinationStockPointId });
    if (f.destinationBusinessUnitId) and.push({ destinationBusinessUnitId: f.destinationBusinessUnitId });
    if (f.type) and.push({ type: f.type });
    if (f.createdById) and.push({ createdById: f.createdById });

    const k = f.kpiWhere;
    if (k) {
      switch (k.kind) {
        case 'TO_APPROVE':
          and.push({
            createdById: { not: k.excludeCreatorId },
            OR: [
              { status: 'SUBMITTED', originStockPointId: { in: ids } },
              { status: 'AWAITING_DESTINATION', destinationStockPointId: { in: ids } },
            ],
          });
          break;
        case 'TO_SHIP':
          and.push({ status: 'APPROVED', originStockPointId: { in: ids } });
          break;
        case 'IN_TRANSIT':
          and.push({ status: 'SHIPPED' });
          break;
        case 'TO_RECEIVE':
          and.push({ status: 'SHIPPED', destinationStockPointId: { in: ids } });
          break;
        case 'DISCREPANCIES':
          and.push({ status: 'RECEIVED_WITH_DISCREPANCIES' });
          break;
        case 'IDS':
          and.push({ id: { in: k.ids } });
          break;
      }
    }
    return { AND: and };
  }

  async list(f: TransferListFilter): Promise<{ items: TransferListRow[]; total: number }> {
    if (!f.scopeIds.length) return { items: [], total: 0 };
    const where = this.where(f);
    const [rows, total] = await Promise.all([
      this.prisma.transfer.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: (f.page - 1) * f.pageSize,
        take: f.pageSize,
        include: {
          origin: { select: POINT_SELECT },
          destination: { select: POINT_SELECT },
          lines: {
            select: {
              requestedQty: true,
              approvedQty: true,
              shippedQty: true,
              unitCost: true,
              product: { select: { costPrice: true } },
            },
          },
        },
      }),
      this.prisma.transfer.count({ where }),
    ]);
    const users = await this.userRefs(rows.map((r) => r.createdById));
    const items = rows.map((t): TransferListRow => {
      const origin = toPointInfo(t.origin);
      const destination = toPointInfo(t.destination);
      let totalQty = 0;
      let totalValue = 0;
      for (const l of t.lines) {
        const qty = num(l.shippedQty ?? l.approvedQty ?? l.requestedQty);
        totalQty += qty;
        totalValue += qty * (numOrNull(l.unitCost) ?? num(l.product.costPrice));
      }
      return {
        facts: factsOf(t, origin, destination),
        id: t.id,
        number: t.number,
        status: t.status as TransferStatus,
        type: t.type as TransferType,
        priority: t.priority,
        createdAt: t.createdAt,
        submittedAt: t.submittedAt,
        shippedAt: t.shippedAt,
        expectedArrivalDate: t.expectedArrivalDate,
        origin: pointRef(origin),
        destination: pointRef(destination),
        createdBy: users.get(t.createdById) ?? null,
        lineCount: t.lines.length,
        totalQty: round(totalQty),
        totalValue: Math.round(totalValue * 100) / 100,
        transitAlertDays: origin.transitAlertDays,
      };
    });
    return { items, total };
  }

  async statusCounts(f: TransferListFilter): Promise<Partial<Record<TransferStatus, number>>> {
    if (!f.scopeIds.length) return {};
    const rows = await this.prisma.transfer.groupBy({ by: ['status'], where: this.where(f, false), _count: { _all: true } });
    return Object.fromEntries(rows.map((r) => [r.status, r._count._all]));
  }

  async count(f: TransferListFilter): Promise<number> {
    if (!f.scopeIds.length) return 0;
    return this.prisma.transfer.count({ where: this.where(f) });
  }

  async shippedInScope(organizationId: string, scopeIds: string[]): Promise<ShippedSummary[]> {
    if (!scopeIds.length) return [];
    const rows = await this.prisma.transfer.findMany({
      where: {
        organizationId,
        status: 'SHIPPED',
        OR: [{ originStockPointId: { in: scopeIds } }, { destinationStockPointId: { in: scopeIds } }],
      },
      select: {
        id: true,
        originStockPointId: true,
        destinationStockPointId: true,
        shippedAt: true,
        expectedArrivalDate: true,
        origin: { select: { businessUnit: { select: { transitAlertDays: true } } } },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      originStockPointId: r.originStockPointId,
      destinationStockPointId: r.destinationStockPointId,
      shippedAt: r.shippedAt,
      expectedArrivalDate: r.expectedArrivalDate,
      transitAlertDays: r.origin.businessUnit.transitAlertDays,
    }));
  }

  async productCandidates(input: {
    organizationId: string;
    originStockPointId: string;
    destinationStockPointId?: string;
    search?: string;
    productIds?: string[];
  }): Promise<ProductCandidate[]> {
    const where: Prisma.ProductWhereInput = { organizationId: input.organizationId, status: 'ACTIVE' };
    if (input.productIds?.length) {
      where.id = { in: input.productIds };
    } else if (input.search) {
      const s = input.search.trim();
      where.OR = [
        { name: { contains: s, mode: 'insensitive' } },
        { sku: { contains: s, mode: 'insensitive' } },
        { barcodes: { some: { code: s } } },
      ];
    }
    const products = await this.prisma.product.findMany({
      where,
      take: input.productIds?.length ? 200 : 20,
      orderBy: { name: 'asc' },
      select: {
        id: true,
        sku: true,
        name: true,
        tracksExpiry: true,
        costPrice: true,
        unitOfMeasure: { select: { code: true } },
        barcodes: { select: { code: true } },
        packagings: { select: { name: true, factor: true } },
      },
    });
    const ids = products.map((p) => p.id);
    const [origin, destination, expiredRows] = await Promise.all([
      this.stockSnapshots(input.originStockPointId, ids),
      input.destinationStockPointId ? this.stockSnapshots(input.destinationStockPointId, ids) : Promise.resolve(null),
      ids.length
        ? this.prisma.$queryRaw<{ productId: string; quantity: number }[]>`
            SELECT "productId", SUM(quantity)::float8 AS quantity FROM stock_lots
            WHERE "stockPointId" = ${input.originStockPointId}::uuid AND "productId" = ANY(${ids}::uuid[])
              AND quantity > 0 AND "expiryDate" < CURRENT_DATE
            GROUP BY 1`
        : Promise.resolve([]),
    ]);
    const expired = new Map(expiredRows.map((r) => [r.productId, r.quantity]));
    return products.map((p) => ({
      id: p.id,
      sku: p.sku,
      name: p.name,
      unitCode: p.unitOfMeasure.code,
      tracksExpiry: p.tracksExpiry,
      costPrice: num(p.costPrice),
      originExpired: expired.get(p.id) ?? 0,
      barcodes: p.barcodes.map((b) => b.code),
      packagings: p.packagings.map((k) => ({ name: k.name, factor: num(k.factor) })),
      origin: origin.get(p.id)!,
      destination: destination ? destination.get(p.id)! : null,
    }));
  }

  async stockSnapshots(stockPointId: string, productIds: string[]): Promise<Map<string, StockSnapshot>> {
    if (!productIds.length) return new Map();
    const rows = await this.prisma.$queryRaw<
      { product_id: string; quantity: number; reserved: number; min_stock: number; max_stock: number | null }[]
    >`
      SELECT p.id AS product_id, COALESCE(sb.quantity, 0)::float8 AS quantity, COALESCE(sb.reserved, 0)::float8 AS reserved,
             COALESCE(sb."minStock", p."defaultMinStock")::float8 AS min_stock,
             COALESCE(sb."maxStock", p."defaultMaxStock")::float8 AS max_stock
      FROM products p
      LEFT JOIN stock_balances sb ON sb."productId" = p.id AND sb."stockPointId" = ${stockPointId}::uuid
      WHERE p.id = ANY(${productIds}::uuid[])`;
    return new Map(
      rows.map((r) => [r.product_id, { quantity: r.quantity, reserved: r.reserved, minStock: r.min_stock, maxStock: r.max_stock }]),
    );
  }

  async originLots(stockPointId: string, productIds: string[]): Promise<Map<string, LotStock[]>> {
    const map = new Map<string, LotStock[]>();
    if (!productIds.length) return map;
    const lots = await this.prisma.stockLot.findMany({
      where: { stockPointId, productId: { in: productIds }, quantity: { gt: 0 } },
      orderBy: [{ expiryDate: 'asc' }, { lotNumber: 'asc' }],
    });
    for (const l of lots) {
      const list = map.get(l.productId) ?? [];
      list.push({ lotNumber: l.lotNumber, expiryDate: l.expiryDate, quantity: num(l.quantity) });
      map.set(l.productId, list);
    }
    return map;
  }

  async findDiscrepancy(organizationId: string, id: string): Promise<DiscrepancyState | null> {
    const d = await this.prisma.transferDiscrepancy.findFirst({
      where: { id, organizationId },
      include: { line: { select: { unitCost: true, product: { select: { costPrice: true } } } } },
    });
    return d ? toDiscrepancy(d, numOrNull(d.line.unitCost) ?? num(d.line.product.costPrice)) : null;
  }

  private async userRefs(ids: (string | null)[]): Promise<Map<string, UserRef>> {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    if (!unique.length) return new Map();
    const users = await this.prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true } });
    return new Map(users.map((u) => [u.id, u]));
  }

  // ─── Comandos ──────────────────────────────────────────────────────────────

  async saveDraft(input: DraftInput): Promise<string> {
    const header = {
      type: input.type,
      priority: input.priority,
      originStockPointId: input.origin.id,
      destinationStockPointId: input.destination.id,
      originBusinessUnitId: input.origin.businessUnitId,
      destinationBusinessUnitId: input.destination.businessUnitId,
      expectedShipDate: input.expectedShipDate,
      expectedArrivalDate: input.expectedArrivalDate,
      notes: input.notes,
    };
    const lines = input.lines.map((l, i) => ({
      lineNo: i + 1,
      productId: l.productId,
      requestedQty: l.quantity,
      lotNumber: l.lotNumber,
      notes: l.notes,
    }));
    return this.prisma.$transaction(async (tx) => {
      if (input.id) {
        await transition(tx, input.organizationId, input.id, ['DRAFT'], header);
        await tx.transferLine.deleteMany({ where: { transferId: input.id } });
        await tx.transferLine.createMany({ data: lines.map((l) => ({ ...l, transferId: input.id! })) });
        await recordEvent(tx, { organizationId: input.organizationId, documentType: DOC, documentId: input.id, action: 'UPDATED', userId: input.actorId, data: { lines: lines.length } });
        return input.id;
      }
      const created = await tx.transfer.create({
        data: { organizationId: input.organizationId, createdById: input.actorId, status: 'DRAFT', ...header, lines: { create: lines } },
      });
      await recordEvent(tx, { organizationId: input.organizationId, documentType: DOC, documentId: created.id, action: 'CREATED', userId: input.actorId, data: { lines: lines.length } });
      return created.id;
    });
  }

  async deleteDraft(organizationId: string, id: string, actorId: string): Promise<void> {
    const { count } = await this.prisma.transfer.deleteMany({ where: { id, organizationId, status: 'DRAFT', number: null } });
    if (count !== 1) throw new TransferChangedError();
    void actorId;
  }

  async submit(cmd: SubmitCommand): Promise<TransferStatus> {
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.transfer.findFirstOrThrow({
        where: { id: cmd.id, organizationId: cmd.organizationId },
        select: { number: true, lines: { select: { id: true, productId: true, requestedQty: true } } },
      });
      const number =
        current.number ??
        (await nextDocumentNumber(tx, {
          organizationId: cmd.organizationId,
          businessUnitId: cmd.origin.businessUnitId,
          businessUnitCode: cmd.origin.businessUnitCode,
          docType: 'REM',
        }));
      const now = new Date();
      await transition(tx, cmd.organizationId, cmd.id, ['DRAFT'], {
        number,
        status: 'SUBMITTED',
        submittedAt: now,
        requiresDestinationApproval: cmd.requiresDestinationApproval,
        rejectionReason: null,
      });
      await recordEvent(tx, { organizationId: cmd.organizationId, documentType: DOC, documentId: cmd.id, action: 'SUBMITTED', userId: cmd.actorId, data: { number } });
      if (!cmd.autoApprove) return 'SUBMITTED';

      await StockLedger.reserve(
        tx,
        cmd.organizationId,
        current.lines.map((l) => ({ stockPointId: cmd.origin.id, productId: l.productId, quantity: num(l.requestedQty) })),
      );
      for (const l of current.lines) {
        await tx.transferLine.update({ where: { id: l.id }, data: { approvedQty: l.requestedQty } });
      }
      await transition(tx, cmd.organizationId, cmd.id, ['SUBMITTED'], { status: 'APPROVED', approvedAt: now });
      await recordEvent(tx, {
        organizationId: cmd.organizationId,
        documentType: DOC,
        documentId: cmd.id,
        action: 'AUTO_APPROVED',
        userId: null,
        comment: 'Aprovação automática: a UN não requer aprovação de remessas internas',
      });
      return 'APPROVED';
    });
  }

  async withdraw(organizationId: string, id: string, actorId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await transition(tx, organizationId, id, ['SUBMITTED'], { status: 'DRAFT', submittedAt: null });
      await recordEvent(tx, { organizationId, documentType: DOC, documentId: id, action: 'WITHDRAWN', userId: actorId });
    });
  }

  async approve(cmd: ApproveCommand): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      await transition(tx, cmd.organizationId, cmd.id, ['SUBMITTED'], {
        status: cmd.nextStatus,
        approvedById: cmd.actorId,
        approvedAt: now,
      });
      for (const l of cmd.lines) {
        await tx.transferLine.update({ where: { id: l.lineId }, data: { approvedQty: l.approvedQty, approvalNote: l.note } });
      }
      await StockLedger.reserve(
        tx,
        cmd.organizationId,
        cmd.lines.filter((l) => l.approvedQty > 0).map((l) => ({ stockPointId: cmd.originStockPointId, productId: l.productId, quantity: l.approvedQty })),
      );
      await recordEvent(tx, {
        organizationId: cmd.organizationId,
        documentType: DOC,
        documentId: cmd.id,
        action: cmd.nextStatus === 'APPROVED' ? 'APPROVED' : 'APPROVED_ORIGIN',
        userId: cmd.actorId,
        comment: cmd.comment,
        data: { lines: cmd.lines.map((l) => ({ lineId: l.lineId, approvedQty: l.approvedQty, note: l.note })) },
      });
    });
  }

  async reject(organizationId: string, id: string, actorId: string, reason: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await transition(tx, organizationId, id, ['SUBMITTED'], { status: 'REJECTED', rejectedById: actorId, rejectedAt: new Date(), rejectionReason: reason });
      await recordEvent(tx, { organizationId, documentType: DOC, documentId: id, action: 'REJECTED', userId: actorId, comment: reason });
      // UC-T09 A4 — a requisição de origem volta a poder ser atendida.
      await RequisitionTransferHooks.onTransferVoided(tx, { organizationId, transferId: id, actorId, reason, action: 'REJECTED' });
    });
  }

  async accept(organizationId: string, id: string, actorId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await transition(tx, organizationId, id, ['AWAITING_DESTINATION'], {
        status: 'APPROVED',
        destinationApprovedById: actorId,
        destinationApprovedAt: new Date(),
      });
      await recordEvent(tx, { organizationId, documentType: DOC, documentId: id, action: 'DESTINATION_ACCEPTED', userId: actorId });
    });
  }

  async decline(header: TransferHeader, actorId: string, reason: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await transition(tx, header.organizationId, header.id, ['AWAITING_DESTINATION'], {
        status: 'REJECTED',
        rejectedById: actorId,
        rejectedAt: new Date(),
        rejectionReason: reason,
      });
      await StockLedger.release(tx, header.organizationId, reservedItems(header));
      await recordEvent(tx, { organizationId: header.organizationId, documentType: DOC, documentId: header.id, action: 'DESTINATION_DECLINED', userId: actorId, comment: reason });
      // UC-T09 A4 — a requisição de origem volta a poder ser atendida.
      await RequisitionTransferHooks.onTransferVoided(tx, { organizationId: header.organizationId, transferId: header.id, actorId, reason, action: 'DESTINATION_DECLINED' });
    });
  }

  async cancel(header: TransferHeader, actorId: string, reason: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await transition(tx, header.organizationId, header.id, [header.status as DbTransferStatus], {
        status: 'CANCELLED',
        cancelledById: actorId,
        cancelledAt: new Date(),
        cancellationReason: reason,
      });
      const released = header.status === 'APPROVED' || header.status === 'AWAITING_DESTINATION' ? reservedItems(header) : [];
      await StockLedger.release(tx, header.organizationId, released);
      await recordEvent(tx, {
        organizationId: header.organizationId,
        documentType: DOC,
        documentId: header.id,
        action: 'CANCELLED',
        userId: actorId,
        comment: reason,
        data: { releasedQty: round(released.reduce((s, i) => s + i.quantity, 0)) },
      });
      // UC-T09 A4 / UC-T07 A1 — a requisição de origem volta a poder ser atendida.
      await RequisitionTransferHooks.onTransferVoided(tx, { organizationId: header.organizationId, transferId: header.id, actorId, reason, action: 'CANCELLED' });
    });
  }

  async ship(cmd: ShipCommand): Promise<{ remainderTransferId: string | null }> {
    const h = cmd.header;
    return this.prisma.$transaction(async (tx) => {
      await transition(tx, h.organizationId, h.id, ['APPROVED'], {
        status: 'SHIPPED',
        shippedById: cmd.actorId,
        shippedAt: cmd.transport.shippedAt,
        volumes: cmd.transport.volumes,
        transportMode: cmd.transport.transportMode,
        carrierName: cmd.transport.carrierName,
        vehiclePlate: cmd.transport.vehiclePlate,
        driverName: cmd.transport.driverName,
      });

      const movements: MovementInput[] = [];
      const base = {
        organizationId: h.organizationId,
        stockPointId: h.originStockPointId,
        type: 'TRANSFER_SHIPMENT' as const,
        direction: 'OUT' as const,
        documentType: DOC,
        documentId: h.id,
        documentNumber: cmd.number,
        userId: cmd.actorId,
      };
      for (const l of cmd.lines) {
        await tx.transferLine.update({
          where: { id: l.lineId },
          data: { shippedQty: l.shippedQty, unitCost: l.unitCost, shipNote: l.reason },
        });
        if (l.lots.length) {
          await tx.transferLineLot.createMany({
            data: l.lots.map((a) => ({ lineId: l.lineId, lotNumber: a.lotNumber, expiryDate: a.expiryDate, shippedQty: a.quantity })),
          });
          for (const a of l.lots) {
            movements.push({ ...base, productId: l.productId, quantity: a.quantity, unitCost: l.unitCost, lot: { lotNumber: a.lotNumber, expiryDate: a.expiryDate } });
          }
        } else {
          movements.push({ ...base, productId: l.productId, quantity: l.shippedQty, unitCost: l.unitCost });
        }
      }

      // Liberta a reserva do expedido; o saldo não expedido é libertado ou passa para a remessa de saldo (A1).
      const keepReserved = cmd.remainder === 'NEW_TRANSFER';
      await StockLedger.release(
        tx,
        h.organizationId,
        cmd.lines.map((l) => ({
          stockPointId: h.originStockPointId,
          productId: l.productId,
          quantity: keepReserved ? Math.min(l.shippedQty, l.approvedQty) : l.approvedQty,
        })),
      );
      await StockLedger.move(tx, movements);
      await StockLedger.ensureBalances(
        tx,
        h.organizationId,
        cmd.lines.filter((l) => l.shippedQty > 0).map((l) => ({ stockPointId: h.destinationStockPointId, productId: l.productId })),
      );

      let remainderTransferId: string | null = null;
      const remainder = cmd.lines
        .map((l) => ({ productId: l.productId, quantity: round(l.approvedQty - l.shippedQty) }))
        .filter((l) => l.quantity > 0);
      // UC-T09 — a remessa de saldo continua ligada à requisição; um saldo cancelado reabre a requisição.
      const { requisitionId } = (await tx.transfer.findUnique({ where: { id: h.id }, select: { requisitionId: true } })) ?? {};
      if (!keepReserved && remainder.length) {
        await RequisitionTransferHooks.onTransferShortShipped(tx, {
          organizationId: h.organizationId,
          transferId: h.id,
          transferNumber: cmd.number,
          actorId: cmd.actorId,
          shortfalls: remainder,
        });
      }
      if (keepReserved && remainder.length) {
        const created = await tx.transfer.create({
          data: {
            organizationId: h.organizationId,
            number: await nextDocumentNumber(tx, {
              organizationId: h.organizationId,
              businessUnitId: cmd.origin.businessUnitId,
              businessUnitCode: cmd.origin.businessUnitCode,
              docType: 'REM',
            }),
            type: h.type,
            status: 'APPROVED',
            priority: h.priority,
            originStockPointId: h.originStockPointId,
            destinationStockPointId: h.destinationStockPointId,
            originBusinessUnitId: h.originBusinessUnitId,
            destinationBusinessUnitId: h.destinationBusinessUnitId,
            createdById: cmd.actorId,
            submittedAt: new Date(),
            approvedById: h.approvedById,
            approvedAt: new Date(),
            parentTransferId: h.id,
            requisitionId: requisitionId ?? null,
            notes: `Saldo da remessa ${cmd.number}`,
            lines: { create: remainder.map((r, i) => ({ lineNo: i + 1, productId: r.productId, requestedQty: r.quantity, approvedQty: r.quantity })) },
          },
        });
        remainderTransferId = created.id;
        await recordEvent(tx, {
          organizationId: h.organizationId,
          documentType: DOC,
          documentId: created.id,
          action: 'CREATED_FROM_REMAINDER',
          userId: cmd.actorId,
          data: { parentId: h.id, parentNumber: cmd.number },
        });
      }

      await recordEvent(tx, {
        organizationId: h.organizationId,
        documentType: DOC,
        documentId: h.id,
        action: 'SHIPPED',
        userId: cmd.actorId,
        data: {
          volumes: cmd.transport.volumes,
          transportMode: cmd.transport.transportMode,
          carrierName: cmd.transport.carrierName,
          reductions: cmd.lines.filter((l) => l.shippedQty < l.approvedQty).map((l) => ({ lineId: l.lineId, approvedQty: l.approvedQty, shippedQty: l.shippedQty, reason: l.reason })),
          remainder: remainder.length ? cmd.remainder : null,
          remainderTransferId,
        },
      });
      return { remainderTransferId };
    });
  }

  async saveReceivingDraft(organizationId: string, id: string, actorId: string, draft: unknown): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await transition(tx, organizationId, id, ['SHIPPED'], { receivingDraft: JSON.parse(JSON.stringify(draft)) as Prisma.InputJsonValue });
      await recordEvent(tx, { organizationId, documentType: DOC, documentId: id, action: 'COUNT_SAVED', userId: actorId });
    });
  }

  async receive(cmd: ReceiveCommand): Promise<TransferStatus> {
    const h = cmd.header;
    return this.prisma.$transaction(async (tx) => {
      const hasDiscrepancies =
        cmd.rows.some((r) => r.discrepancies.length) || cmd.unexpected.some((u) => u.discrepancies.length);
      const now = new Date();
      const status: TransferStatus = hasDiscrepancies ? 'RECEIVED_WITH_DISCREPANCIES' : 'CLOSED';
      await transition(tx, h.organizationId, h.id, ['SHIPPED'], {
        status,
        receivedById: cmd.actorId,
        receivedAt: now,
        receivedVolumes: cmd.receivedVolumes,
        receivingDraft: Prisma.JsonNull,
        closedAt: hasDiscrepancies ? null : now,
      });

      // Linhas não previstas (A3)
      const rows = [...cmd.rows];
      for (const u of cmd.unexpected) {
        const line = await tx.transferLine.create({
          data: {
            transferId: h.id,
            lineNo: u.lineNo,
            productId: u.productId,
            requestedQty: 0,
            approvedQty: 0,
            shippedQty: 0,
            unitCost: u.unitCost,
            unexpected: true,
            receiveNote: u.notes,
          },
        });
        if (u.lot) {
          await tx.transferLineLot.create({ data: { lineId: line.id, lotNumber: u.lot.lotNumber, expiryDate: u.lot.expiryDate, shippedQty: 0 } });
        }
        rows.push({ ...u, lineId: line.id });
      }

      const totals = new Map<string, { received: number; damaged: number; notes: string | null }>();
      const movements: MovementInput[] = [];
      for (const r of rows) {
        const t = totals.get(r.lineId) ?? { received: 0, damaged: 0, notes: null };
        t.received = round(t.received + r.received);
        t.damaged = round(t.damaged + r.damaged);
        t.notes = [t.notes, r.notes].filter(Boolean).join(' · ') || null;
        totals.set(r.lineId, t);
        if (r.lot) {
          await tx.transferLineLot.update({
            where: { lineId_lotNumber: { lineId: r.lineId, lotNumber: r.lot.lotNumber } },
            data: { receivedQty: r.received, damagedQty: r.damaged },
          });
        }
        if (r.entered > 0) {
          movements.push({
            organizationId: h.organizationId,
            stockPointId: h.destinationStockPointId,
            productId: r.productId,
            type: 'TRANSFER_RECEIPT',
            direction: 'IN',
            quantity: r.entered,
            unitCost: r.unitCost,
            documentType: DOC,
            documentId: h.id,
            documentNumber: cmd.number,
            userId: cmd.actorId,
            lot: r.lot,
          });
        }
        for (const d of r.discrepancies) {
          await tx.transferDiscrepancy.create({
            data: {
              organizationId: h.organizationId,
              transferId: h.id,
              lineId: r.lineId,
              productId: r.productId,
              lotNumber: r.lot?.lotNumber ?? null,
              expiryDate: r.lot?.expiryDate ?? null,
              type: d.type,
              quantity: d.quantity,
            },
          });
        }
      }
      for (const [lineId, t] of totals) {
        await tx.transferLine.update({ where: { id: lineId }, data: { receivedQty: t.received, damagedQty: t.damaged, receiveNote: t.notes } });
      }
      await StockLedger.move(tx, movements);

      await recordEvent(tx, {
        organizationId: h.organizationId,
        documentType: DOC,
        documentId: h.id,
        action: hasDiscrepancies ? 'RECEIVED_WITH_DISCREPANCIES' : 'RECEIVED',
        userId: cmd.actorId,
        data: {
          receivedVolumes: cmd.receivedVolumes,
          discrepancies: rows.reduce((s, r) => s + r.discrepancies.length, 0),
        },
      });
      if (!hasDiscrepancies) {
        await recordEvent(tx, { organizationId: h.organizationId, documentType: DOC, documentId: h.id, action: 'CLOSED', userId: null });
      }
      return status;
    });
  }

  async refuse(cmd: RefuseCommand): Promise<{ returnTransferId: string }> {
    const h = cmd.header;
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      await transition(tx, h.organizationId, h.id, ['SHIPPED'], {
        status: 'CLOSED',
        closedAt: now,
        receivedById: cmd.actorId,
        rejectionReason: cmd.reason,
      });
      const returnId = await this.createReturn(tx, {
        header: h,
        actorId: cmd.actorId,
        destinationPoint: cmd.destination,
        parentNumber: cmd.number,
        lines: h.lines
          .filter((l) => (l.shippedQty ?? 0) > 0)
          .map((l) => ({
            productId: l.productId,
            quantity: l.shippedQty ?? 0,
            unitCost: l.unitCost ?? 0,
            lots: l.lots.filter((x) => x.shippedQty > 0),
          })),
        notes: `Retorno por recusa da remessa ${cmd.number}: ${cmd.reason}`,
      });
      await recordEvent(tx, {
        organizationId: h.organizationId,
        documentType: DOC,
        documentId: h.id,
        action: 'REFUSED',
        userId: cmd.actorId,
        comment: cmd.reason,
        data: { returnTransferId: returnId },
      });
      return { returnTransferId: returnId };
    });
  }

  /** Remessa de Retorno destino → origem, já em trânsito (sem saída no destino: nunca entrou em stock). */
  private async createReturn(
    tx: Tx,
    input: {
      header: TransferHeader;
      actorId: string;
      destinationPoint: PointInfo;
      parentNumber: string;
      lines: { productId: string; quantity: number; unitCost: number; lots: { lotNumber: string; expiryDate: Date; shippedQty: number }[] }[];
      notes: string;
    },
  ): Promise<string> {
    const h = input.header;
    const now = new Date();
    const created = await tx.transfer.create({
      data: {
        organizationId: h.organizationId,
        number: await nextDocumentNumber(tx, {
          organizationId: h.organizationId,
          businessUnitId: input.destinationPoint.businessUnitId,
          businessUnitCode: input.destinationPoint.businessUnitCode,
          docType: 'REM',
        }),
        type: 'RETURN',
        status: 'SHIPPED',
        originStockPointId: h.destinationStockPointId,
        destinationStockPointId: h.originStockPointId,
        originBusinessUnitId: h.destinationBusinessUnitId,
        destinationBusinessUnitId: h.originBusinessUnitId,
        createdById: input.actorId,
        submittedAt: now,
        approvedById: input.actorId,
        approvedAt: now,
        shippedById: input.actorId,
        shippedAt: now,
        parentTransferId: h.id,
        notes: input.notes,
      },
    });
    let lineNo = 1;
    for (const l of input.lines) {
      await tx.transferLine.create({
        data: {
          transferId: created.id,
          lineNo: lineNo++,
          productId: l.productId,
          requestedQty: l.quantity,
          approvedQty: l.quantity,
          shippedQty: l.quantity,
          unitCost: l.unitCost,
          lots: { create: l.lots.map((x) => ({ lotNumber: x.lotNumber, expiryDate: x.expiryDate, shippedQty: x.shippedQty })) },
        },
      });
    }
    await StockLedger.ensureBalances(tx, h.organizationId, input.lines.map((l) => ({ stockPointId: h.originStockPointId, productId: l.productId })));
    await recordEvent(tx, {
      organizationId: h.organizationId,
      documentType: DOC,
      documentId: created.id,
      action: 'CREATED_AS_RETURN',
      userId: input.actorId,
      data: { parentId: h.id, parentNumber: input.parentNumber },
    });
    return created.id;
  }

  async resolveDiscrepancy(cmd: ResolveCommand): Promise<{ followUpTransferId: string | null; transferClosed: boolean }> {
    const h = cmd.header;
    const d = cmd.discrepancy;
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.transferDiscrepancy.updateMany({
        where: { id: d.id, status: { in: ['OPEN', 'DISPUTED'] } },
        data: {
          status: 'RESOLVED',
          resolution: cmd.resolution,
          responsible: cmd.responsible,
          comment: cmd.comment,
          resolvedById: cmd.actorId,
          resolvedAt: new Date(),
        },
      });
      if (count !== 1) throw new TransferChangedError();

      const lot = d.lotNumber && d.expiryDate ? { lotNumber: d.lotNumber, expiryDate: d.expiryDate } : null;
      const base = {
        organizationId: h.organizationId,
        productId: d.productId,
        type: 'TRANSFER_DISCREPANCY' as const,
        quantity: d.quantity,
        unitCost: d.unitCost,
        documentType: DOC,
        documentId: h.id,
        documentNumber: cmd.number,
        userId: cmd.actorId,
        lot,
        notes: `${d.type}/${cmd.resolution}: ${cmd.comment}`,
      };
      const movements: MovementInput[] = [];
      if (cmd.effects.originOut) movements.push({ ...base, stockPointId: h.originStockPointId, direction: 'OUT' });
      if (cmd.effects.originIn) movements.push({ ...base, stockPointId: h.originStockPointId, direction: 'IN' });
      if (cmd.effects.destinationIn) movements.push({ ...base, stockPointId: h.destinationStockPointId, direction: 'IN' });
      await StockLedger.move(tx, movements);

      let followUpTransferId: string | null = null;
      if (cmd.effects.complementaryTransfer) {
        const now = new Date();
        const created = await tx.transfer.create({
          data: {
            organizationId: h.organizationId,
            number: await nextDocumentNumber(tx, {
              organizationId: h.organizationId,
              businessUnitId: cmd.origin.businessUnitId,
              businessUnitCode: cmd.origin.businessUnitCode,
              docType: 'REM',
            }),
            type: h.type === 'RETURN' ? 'INTERNAL' : h.type,
            status: 'APPROVED',
            originStockPointId: h.originStockPointId,
            destinationStockPointId: h.destinationStockPointId,
            originBusinessUnitId: h.originBusinessUnitId,
            destinationBusinessUnitId: h.destinationBusinessUnitId,
            createdById: cmd.actorId,
            submittedAt: now,
            approvedById: cmd.actorId,
            approvedAt: now,
            parentTransferId: h.id,
            notes: `Envio complementar da remessa ${cmd.number}`,
            lines: { create: [{ lineNo: 1, productId: d.productId, requestedQty: d.quantity, approvedQty: d.quantity, lotNumber: d.lotNumber }] },
          },
        });
        await StockLedger.reserve(tx, h.organizationId, [{ stockPointId: h.originStockPointId, productId: d.productId, quantity: d.quantity }]);
        await recordEvent(tx, {
          organizationId: h.organizationId,
          documentType: DOC,
          documentId: created.id,
          action: 'CREATED_AS_COMPLEMENT',
          userId: cmd.actorId,
          data: { parentId: h.id, parentNumber: cmd.number },
        });
        followUpTransferId = created.id;
      }
      if (cmd.effects.returnTransfer) {
        followUpTransferId = await this.createReturn(tx, {
          header: h,
          actorId: cmd.actorId,
          destinationPoint: cmd.destination,
          parentNumber: cmd.number,
          lines: [
            {
              productId: d.productId,
              quantity: d.quantity,
              unitCost: d.unitCost,
              lots: lot ? [{ ...lot, shippedQty: d.quantity }] : [],
            },
          ],
          notes: `Retorno de divergência (${d.type}) da remessa ${cmd.number}`,
        });
      }
      if (followUpTransferId) {
        await tx.transferDiscrepancy.update({ where: { id: d.id }, data: { followUpTransferId } });
      }

      await recordEvent(tx, {
        organizationId: h.organizationId,
        documentType: DOC,
        documentId: h.id,
        action: 'DISCREPANCY_RESOLVED',
        userId: cmd.actorId,
        comment: cmd.comment,
        data: { discrepancyId: d.id, type: d.type, quantity: d.quantity, resolution: cmd.resolution, responsible: cmd.responsible, followUpTransferId },
      });

      const pending = await tx.transferDiscrepancy.count({ where: { transferId: h.id, status: { not: 'RESOLVED' } } });
      let transferClosed = false;
      if (pending === 0) {
        await transition(tx, h.organizationId, h.id, ['RECEIVED_WITH_DISCREPANCIES'], { status: 'CLOSED', closedAt: new Date() });
        await recordEvent(tx, { organizationId: h.organizationId, documentType: DOC, documentId: h.id, action: 'CLOSED', userId: null });
        transferClosed = true;
      }
      return { followUpTransferId, transferClosed };
    });
  }

  async disputeDiscrepancy(organizationId: string, d: DiscrepancyState, actorId: string, reason: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.transferDiscrepancy.updateMany({
        where: { id: d.id, organizationId, status: 'OPEN' },
        data: { status: 'DISPUTED', disputeReason: reason, disputedById: actorId, disputedAt: new Date() },
      });
      if (count !== 1) throw new TransferChangedError();
      await recordEvent(tx, {
        organizationId,
        documentType: DOC,
        documentId: d.transferId,
        action: 'DISCREPANCY_DISPUTED',
        userId: actorId,
        comment: reason,
        data: { discrepancyId: d.id, type: d.type, quantity: d.quantity },
      });
    });
  }

  async recordGuidePrint(organizationId: string, id: string, actorId: string): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const t = await tx.transfer.update({ where: { id, organizationId }, data: { guidePrintCount: { increment: 1 } }, select: { guidePrintCount: true } });
      await recordEvent(tx, {
        organizationId,
        documentType: DOC,
        documentId: id,
        action: t.guidePrintCount > 1 ? 'GUIDE_REPRINTED' : 'GUIDE_PRINTED',
        userId: actorId,
        data: { count: t.guidePrintCount },
      });
      return t.guidePrintCount;
    });
  }
}

// ─── Mapeamento ──────────────────────────────────────────────────────────────

/** Transição condicional de estado: falha se outro utilizador mudou a remessa entretanto. */
async function transition(
  tx: Tx,
  organizationId: string,
  id: string,
  from: DbTransferStatus[],
  data: Prisma.TransferUncheckedUpdateManyInput,
): Promise<void> {
  const { count } = await tx.transfer.updateMany({ where: { id, organizationId, status: { in: from } }, data });
  if (count !== 1) throw new TransferChangedError();
}

function reservedItems(h: TransferHeader) {
  return h.lines
    .filter((l) => (l.approvedQty ?? 0) > 0)
    .map((l) => ({ stockPointId: h.originStockPointId, productId: l.productId, quantity: l.approvedQty ?? 0 }));
}

function toPointInfo(p: PointRecord): PointInfo {
  return {
    id: p.id,
    code: p.code,
    name: p.name,
    active: p.status === 'ACTIVE',
    canSendTransfers: p.canSendTransfers,
    canReceiveTransfers: p.canReceiveTransfers,
    businessUnitId: p.businessUnit.id,
    businessUnitCode: p.businessUnit.code,
    businessUnitName: p.businessUnit.name,
    businessUnitActive: p.businessUnit.status === 'ACTIVE',
    requiresInternalTransferApproval: p.businessUnit.requiresInternalTransferApproval,
    allowSelfApproval: p.businessUnit.allowSelfApproval,
    blindReceiving: p.businessUnit.blindReceiving,
    transitAlertDays: p.businessUnit.transitAlertDays,
  };
}

function toPointDetail(p: PointRecord) {
  return {
    ...toPointInfo(p),
    address: p.address,
    phone: p.phone,
    businessUnitNif: p.businessUnit.nif,
    businessUnitAddress: p.businessUnit.address,
  };
}

function pointRef(p: PointInfo) {
  return {
    id: p.id,
    code: p.code,
    name: p.name,
    businessUnitId: p.businessUnitId,
    businessUnitCode: p.businessUnitCode,
    businessUnitName: p.businessUnitName,
  };
}

function factsOf(
  t: { status: DbTransferStatus; number: string | null; createdById: string; originStockPointId: string; destinationStockPointId: string; originBusinessUnitId: string; destinationBusinessUnitId: string },
  origin: PointInfo,
  destination: PointInfo,
) {
  return {
    status: t.status as TransferStatus,
    number: t.number,
    createdById: t.createdById,
    originStockPointId: t.originStockPointId,
    destinationStockPointId: t.destinationStockPointId,
    originBusinessUnitId: t.originBusinessUnitId,
    destinationBusinessUnitId: t.destinationBusinessUnitId,
    originAllowsSelfApproval: origin.allowSelfApproval,
    destinationAllowsSelfApproval: destination.allowSelfApproval,
  };
}

function toLineState(l: HeaderRecord['lines'][number]) {
  return {
    id: l.id,
    lineNo: l.lineNo,
    productId: l.productId,
    lotNumber: l.lotNumber,
    requestedQty: num(l.requestedQty),
    approvedQty: numOrNull(l.approvedQty),
    shippedQty: numOrNull(l.shippedQty),
    receivedQty: numOrNull(l.receivedQty),
    damagedQty: numOrNull(l.damagedQty),
    unitCost: numOrNull(l.unitCost),
    unexpected: l.unexpected,
    lots: l.lots.map((x) => ({ lotNumber: x.lotNumber, expiryDate: x.expiryDate, shippedQty: num(x.shippedQty) })),
  };
}

function toHeader(t: HeaderRecord): TransferHeader {
  const origin = toPointInfo(t.origin);
  const destination = toPointInfo(t.destination);
  return {
    ...factsOf(t, origin, destination),
    id: t.id,
    organizationId: t.organizationId,
    type: t.type as TransferType,
    priority: t.priority,
    approvedById: t.approvedById,
    requiresDestinationApproval: t.requiresDestinationApproval,
    shippedAt: t.shippedAt,
    expectedArrivalDate: t.expectedArrivalDate,
    lines: t.lines.map(toLineState),
  };
}

function toDiscrepancy(
  d: Prisma.TransferDiscrepancyGetPayload<object>,
  unitCost: number,
): DiscrepancyState {
  return {
    id: d.id,
    transferId: d.transferId,
    lineId: d.lineId,
    productId: d.productId,
    lotNumber: d.lotNumber,
    expiryDate: d.expiryDate,
    type: d.type,
    quantity: num(d.quantity),
    status: d.status,
    unitCost,
  };
}
