import { Injectable } from '@nestjs/common';
import { Prisma, RequisitionStatus as DbRequisitionStatus } from '@prisma/client';
import { PrismaService } from '@/shared/infrastructure/database/prisma.service';
import { StockLedger, Tx, nextDocumentNumber, recordEvent, round } from '@/shared/infrastructure/stock/stock-ledger';
import { RequisitionStatus, closeBalance, remainingOf } from '../domain/requisition-policy';
import { RequisitionChangedError } from '../domain/requisition.errors';
import {
  CatalogCandidate,
  DraftInput,
  FulfilCommand,
  IRequisitionRepository,
  PointInfo,
  PointRef,
  ProductInfo,
  RedirectCommand,
  RequisitionDetailData,
  RequisitionListFilter,
  RequisitionListRow,
  RequisitionState,
  StockSnapshot,
  UserRef,
} from '../domain/requisition-repository.interface';

const DOC = 'REQUISITION' as const;
const num = (d: Prisma.Decimal | number | null | undefined): number => (d === null || d === undefined ? 0 : Number(d));

const POINT_SELECT = {
  id: true,
  code: true,
  name: true,
  status: true,
  canSendTransfers: true,
  canReceiveTransfers: true,
  businessUnit: { select: { id: true, code: true, name: true, status: true, requisitionStockVisible: true, requisitionStockVisibleToOperators: true } },
} satisfies Prisma.StockPointSelect;
type PointRecord = Prisma.StockPointGetPayload<{ select: typeof POINT_SELECT }>;

const STATE_INCLUDE = { lines: { orderBy: { lineNo: 'asc' } } } satisfies Prisma.RequisitionInclude;
type StateRecord = Prisma.RequisitionGetPayload<{ include: typeof STATE_INCLUDE }>;

/** Estados "por atender" (A3: inclui Atendida Parcialmente com saldo em aberto). */
const OPEN_WHERE: Prisma.RequisitionWhereInput = {
  OR: [{ status: { in: ['SUBMITTED', 'IN_ANALYSIS'] } }, { status: 'PARTIALLY_FULFILLED', balanceOpen: true }],
};

@Injectable()
export class RequisitionPrismaRepository implements IRequisitionRepository {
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
      select: { id: true, sku: true, name: true, status: true, costPrice: true },
    });
    return rows.map((p) => ({ id: p.id, sku: p.sku, name: p.name, active: p.status === 'ACTIVE', costPrice: num(p.costPrice) }));
  }

  async catalogCandidates(organizationId: string, input: { search?: string; productIds?: string[] }): Promise<CatalogCandidate[]> {
    const where: Prisma.ProductWhereInput = { organizationId, status: 'ACTIVE' };
    if (input.productIds?.length) {
      where.id = { in: input.productIds };
    } else if (input.search) {
      const s = input.search.trim();
      where.OR = [
        { name: { contains: s, mode: 'insensitive' } },
        { sku: { contains: s, mode: 'insensitive' } },
        { barcodes: { some: { code: s } } },
      ];
    } else {
      return [];
    }
    const rows = await this.prisma.product.findMany({
      where,
      take: input.productIds?.length ? 200 : 20,
      orderBy: { name: 'asc' },
      select: {
        id: true,
        sku: true,
        name: true,
        unitOfMeasure: { select: { code: true } },
        barcodes: { select: { code: true } },
        packagings: { select: { name: true, factor: true } },
      },
    });
    return rows.map((p) => ({
      id: p.id,
      sku: p.sku,
      name: p.name,
      unitCode: p.unitOfMeasure.code,
      barcodes: p.barcodes.map((b) => b.code),
      packagings: p.packagings.map((k) => ({ name: k.name, factor: num(k.factor) })),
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
    return new Map(rows.map((r) => [r.product_id, { quantity: r.quantity, reserved: r.reserved, minStock: r.min_stock, maxStock: r.max_stock }]));
  }

  async findState(organizationId: string, id: string): Promise<RequisitionState | null> {
    const r = await this.prisma.requisition.findFirst({ where: { id, organizationId }, include: STATE_INCLUDE });
    return r ? toState(r) : null;
  }

  async getDetail(organizationId: string, id: string): Promise<RequisitionDetailData | null> {
    const r = await this.prisma.requisition.findFirst({
      where: { id, organizationId },
      include: {
        requesting: { select: POINT_SELECT },
        supplying: { select: POINT_SELECT },
        lines: {
          orderBy: { lineNo: 'asc' },
          include: {
            product: {
              select: {
                id: true,
                sku: true,
                name: true,
                costPrice: true,
                category: { select: { name: true } },
                unitOfMeasure: { select: { code: true } },
                packagings: { select: { name: true, factor: true } },
              },
            },
          },
        },
        transfers: {
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            number: true,
            status: true,
            type: true,
            createdAt: true,
            shippedAt: true,
            receivedAt: true,
            lines: { select: { requestedQty: true, approvedQty: true, shippedQty: true } },
          },
        },
      },
    });
    if (!r) return null;

    const [events, parent, children] = await Promise.all([
      this.prisma.documentEvent.findMany({ where: { organizationId, documentType: DOC, documentId: id }, orderBy: { createdAt: 'asc' } }),
      r.parentRequisitionId
        ? this.prisma.requisition.findFirst({ where: { id: r.parentRequisitionId, organizationId }, select: { id: true, number: true } })
        : Promise.resolve(null),
      this.prisma.requisition.findMany({
        where: { organizationId, parentRequisitionId: id },
        orderBy: { createdAt: 'asc' },
        select: { id: true, number: true, status: true, supplying: { select: { name: true } } },
      }),
    ]);
    const users = await this.userRefs([r.createdById, r.analysisById, r.refusedById, r.cancelledById, ...events.map((e) => e.userId)]);
    const u = (userId: string | null) => (userId ? (users.get(userId) ?? null) : null);

    return {
      header: {
        ...toState(r),
        createdAt: r.createdAt,
        submittedAt: r.submittedAt,
        analysisAt: r.analysisAt,
        refusedAt: r.refusedAt,
        refusalReason: r.refusalReason,
        cancelledAt: r.cancelledAt,
        cancellationReason: r.cancellationReason,
        closedAt: r.closedAt,
        users: { createdBy: u(r.createdById), analysisBy: u(r.analysisById), refusedBy: u(r.refusedById), cancelledBy: u(r.cancelledById) },
      },
      requesting: toPointInfo(r.requesting),
      supplying: toPointInfo(r.supplying),
      lines: r.lines.map((l) => ({
        ...toLine(l),
        product: {
          id: l.product.id,
          sku: l.product.sku,
          name: l.product.name,
          unitCode: l.product.unitOfMeasure.code,
          categoryName: l.product.category.name,
          costPrice: num(l.product.costPrice),
          packagings: l.product.packagings.map((p) => ({ name: p.name, factor: num(p.factor) })),
        },
      })),
      transfers: r.transfers.map((t) => ({
        id: t.id,
        number: t.number,
        status: t.status,
        type: t.type,
        createdAt: t.createdAt,
        shippedAt: t.shippedAt,
        receivedAt: t.receivedAt,
        totalQty: round(t.lines.reduce((s, l) => s + num(l.shippedQty ?? l.approvedQty ?? l.requestedQty), 0)),
      })),
      parent,
      children: children.map((c) => ({ id: c.id, number: c.number, status: c.status as RequisitionStatus, supplyingName: c.supplying.name })),
      events: events.map((e) => ({ id: e.id, action: e.action, user: u(e.userId), comment: e.comment, data: e.data, createdAt: e.createdAt })),
    };
  }

  private where(f: Omit<RequisitionListFilter, 'page' | 'pageSize'>, withStatus = true): Prisma.RequisitionWhereInput {
    const ids = f.scopeIds;
    const and: Prisma.RequisitionWhereInput[] = [{ organizationId: f.organizationId }];
    const supplierSide: Prisma.RequisitionWhereInput = { supplyingStockPointId: { in: ids }, status: { not: 'DRAFT' } };
    if (f.tab === 'MINE') and.push({ requestingStockPointId: { in: ids } });
    else if (f.tab === 'TO_FULFIL') and.push(supplierSide);
    else and.push({ OR: [{ requestingStockPointId: { in: ids } }, supplierSide] });

    if (withStatus && f.status) and.push({ status: f.status as DbRequisitionStatus });
    if (f.priority) and.push({ priority: f.priority });
    if (f.requestingStockPointId) and.push({ requestingStockPointId: f.requestingStockPointId });
    if (f.supplyingStockPointId) and.push({ supplyingStockPointId: f.supplyingStockPointId });
    if (f.search) {
      const s = f.search.trim();
      and.push({
        OR: [
          { number: { contains: s, mode: 'insensitive' } },
          { justification: { contains: s, mode: 'insensitive' } },
          { lines: { some: { product: { OR: [{ name: { contains: s, mode: 'insensitive' } }, { sku: { contains: s, mode: 'insensitive' } }] } } } },
        ],
      });
    }
    switch (f.kpi) {
      case 'TO_FULFIL':
        and.push(OPEN_WHERE, { supplyingStockPointId: { in: ids } });
        break;
      case 'AWAITING':
        and.push(OPEN_WHERE, { requestingStockPointId: { in: ids } });
        break;
      case 'DRAFTS':
        and.push({ status: 'DRAFT', requestingStockPointId: { in: ids } });
        break;
      case 'URGENT':
        and.push(OPEN_WHERE, { priority: 'URGENT' });
        break;
      default:
        break;
    }
    return { AND: and };
  }

  async list(f: RequisitionListFilter): Promise<{ items: RequisitionListRow[]; total: number }> {
    if (!f.scopeIds.length) return { items: [], total: 0 };
    const where = this.where(f);
    const [rows, total] = await Promise.all([
      this.prisma.requisition.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: (f.page - 1) * f.pageSize,
        take: f.pageSize,
        include: {
          requesting: { select: POINT_SELECT },
          supplying: { select: POINT_SELECT },
          lines: { orderBy: { lineNo: 'asc' } },
          _count: { select: { transfers: true } },
        },
      }),
      this.prisma.requisition.count({ where }),
    ]);
    const users = await this.userRefs(rows.map((r) => r.createdById));
    return {
      total,
      items: rows.map((r): RequisitionListRow => {
        const state = toState(r);
        return {
          facts: state,
          id: r.id,
          number: r.number,
          status: r.status as RequisitionStatus,
          priority: r.priority,
          balanceOpen: r.balanceOpen,
          createdAt: r.createdAt,
          submittedAt: r.submittedAt,
          neededBy: r.neededBy,
          requesting: pointRef(toPointInfo(r.requesting)),
          supplying: pointRef(toPointInfo(r.supplying)),
          createdBy: users.get(r.createdById) ?? null,
          lineCount: r.lines.length,
          requestedQty: round(state.lines.reduce((s, l) => s + l.requestedQty, 0)),
          fulfilledQty: round(state.lines.reduce((s, l) => s + l.fulfilledQty, 0)),
          closedQty: round(state.lines.reduce((s, l) => s + l.closedQty, 0)),
          transferCount: r._count.transfers,
        };
      }),
    };
  }

  async statusCounts(f: RequisitionListFilter): Promise<Partial<Record<RequisitionStatus, number>>> {
    if (!f.scopeIds.length) return {};
    const rows = await this.prisma.requisition.groupBy({ by: ['status'], where: this.where(f, false), _count: { _all: true } });
    return Object.fromEntries(rows.map((r) => [r.status, r._count._all]));
  }

  async count(f: Omit<RequisitionListFilter, 'page' | 'pageSize'>): Promise<number> {
    if (!f.scopeIds.length) return 0;
    return this.prisma.requisition.count({ where: this.where(f) });
  }

  private async userRefs(ids: (string | null)[]): Promise<Map<string, UserRef>> {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    if (!unique.length) return new Map();
    const users = await this.prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true } });
    return new Map(users.map((x) => [x.id, x]));
  }

  // ─── Comandos ──────────────────────────────────────────────────────────────

  async saveDraft(input: DraftInput): Promise<string> {
    const header = {
      requestingStockPointId: input.requesting.id,
      supplyingStockPointId: input.supplying.id,
      requestingBusinessUnitId: input.requesting.businessUnitId,
      supplyingBusinessUnitId: input.supplying.businessUnitId,
      priority: input.priority,
      neededBy: input.neededBy,
      justification: input.justification,
    };
    const lines = input.lines.map((l, i) => ({ lineNo: i + 1, productId: l.productId, requestedQty: l.quantity, notes: l.notes }));
    return this.prisma.$transaction(async (tx) => {
      if (input.id) {
        await transition(tx, input.organizationId, input.id, ['DRAFT'], header);
        await tx.requisitionLine.deleteMany({ where: { requisitionId: input.id } });
        await tx.requisitionLine.createMany({ data: lines.map((l) => ({ ...l, requisitionId: input.id! })) });
        await recordEvent(tx, { organizationId: input.organizationId, documentType: DOC, documentId: input.id, action: 'UPDATED', userId: input.actorId, data: { lines: lines.length } });
        return input.id;
      }
      const created = await tx.requisition.create({
        data: {
          organizationId: input.organizationId,
          createdById: input.actorId,
          status: 'DRAFT',
          parentRequisitionId: input.parentRequisitionId ?? null,
          ...header,
          lines: { create: lines },
        },
      });
      await recordEvent(tx, {
        organizationId: input.organizationId,
        documentType: DOC,
        documentId: created.id,
        action: input.parentRequisitionId ? 'DUPLICATED' : 'CREATED',
        userId: input.actorId,
        data: { lines: lines.length, parentId: input.parentRequisitionId ?? null },
      });
      return created.id;
    });
  }

  async deleteDraft(organizationId: string, id: string): Promise<void> {
    const { count } = await this.prisma.requisition.deleteMany({ where: { id, organizationId, status: 'DRAFT', number: null } });
    if (count !== 1) throw new RequisitionChangedError();
  }

  async submit(organizationId: string, id: string, actorId: string, requesting: PointInfo): Promise<string> {
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.requisition.findFirstOrThrow({ where: { id, organizationId }, select: { number: true } });
      // UC-T09 4 — REQ-<UN requisitante>-<ANO>-<SEQ>
      const number =
        current.number ??
        (await nextDocumentNumber(tx, {
          organizationId,
          businessUnitId: requesting.businessUnitId,
          businessUnitCode: requesting.businessUnitCode,
          docType: 'REQ',
        }));
      await transition(tx, organizationId, id, ['DRAFT'], { number, status: 'SUBMITTED', submittedAt: new Date() });
      await recordEvent(tx, { organizationId, documentType: DOC, documentId: id, action: 'SUBMITTED', userId: actorId, data: { number } });
      return number;
    });
  }

  async startAnalysis(organizationId: string, id: string, actorId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await transition(tx, organizationId, id, ['SUBMITTED'], { status: 'IN_ANALYSIS', analysisById: actorId, analysisAt: new Date() });
      await recordEvent(tx, { organizationId, documentType: DOC, documentId: id, action: 'ANALYSIS_STARTED', userId: actorId });
    });
  }

  async fulfil(cmd: FulfilCommand): Promise<{ transferId: string; transferNumber: string }> {
    const s = cmd.state;
    return this.prisma.$transaction(async (tx) => {
      await lockAndVerify(tx, s);
      const now = new Date();
      // Passo 5 — abrir a requisição passa-a a Em Análise.
      if (s.status === 'SUBMITTED') {
        await tx.requisition.update({ where: { id: s.id }, data: { status: 'IN_ANALYSIS', analysisById: cmd.actorId, analysisAt: now } });
        await recordEvent(tx, { organizationId: s.organizationId, documentType: DOC, documentId: s.id, action: 'ANALYSIS_STARTED', userId: cmd.actorId });
      }

      // Passo 6 — remessa do fornecedor para o requisitante, já Aprovada (a aprovação do
      // atendedor vale como aprovação; entre UN a aceitação do destino é implícita — 2.2).
      const transferNumber = await nextDocumentNumber(tx, {
        organizationId: s.organizationId,
        businessUnitId: cmd.supplying.businessUnitId,
        businessUnitCode: cmd.supplying.businessUnitCode,
        docType: 'REM',
      });
      const today = startOfToday();
      const transfer = await tx.transfer.create({
        data: {
          organizationId: s.organizationId,
          number: transferNumber,
          type: 'REQUISITION_FULFILMENT',
          status: 'APPROVED',
          priority: s.priority,
          originStockPointId: cmd.supplying.id,
          destinationStockPointId: cmd.requesting.id,
          originBusinessUnitId: cmd.supplying.businessUnitId,
          destinationBusinessUnitId: cmd.requesting.businessUnitId,
          expectedArrivalDate: s.neededBy && s.neededBy >= today ? s.neededBy : null,
          notes: `Atendimento da requisição ${s.number ?? ''}${cmd.comment ? ` — ${cmd.comment}` : ''}`,
          createdById: cmd.actorId,
          submittedAt: now,
          approvedById: cmd.actorId,
          approvedAt: now,
          requiresDestinationApproval: false,
          requisitionId: s.id,
          lines: {
            create: cmd.plan.transferLines.map((l, i) => ({
              lineNo: i + 1,
              productId: l.productId,
              requestedQty: l.quantity,
              approvedQty: l.quantity,
              unitCost: cmd.unitCosts.get(l.productId) ?? 0,
            })),
          },
        },
      });
      // Regra 4.1 — reserva na origem (falha com InsufficientStockError se o disponível não chegar).
      await StockLedger.reserve(
        tx,
        s.organizationId,
        cmd.plan.transferLines.map((l) => ({ stockPointId: cmd.supplying.id, productId: l.productId, quantity: l.quantity })),
      );
      const fromRequisition = `Gerada pelo atendimento da requisição ${s.number ?? ''}`;
      await recordEvent(tx, { organizationId: s.organizationId, documentType: 'TRANSFER', documentId: transfer.id, action: 'CREATED', userId: cmd.actorId, comment: fromRequisition, data: { requisitionId: s.id, lines: cmd.plan.transferLines.length } });
      await recordEvent(tx, { organizationId: s.organizationId, documentType: 'TRANSFER', documentId: transfer.id, action: 'SUBMITTED', userId: cmd.actorId, data: { number: transferNumber } });
      await recordEvent(tx, {
        organizationId: s.organizationId,
        documentType: 'TRANSFER',
        documentId: transfer.id,
        action: 'APPROVED',
        userId: cmd.actorId,
        comment: `Aprovada no atendimento da requisição ${s.number ?? ''}`,
        data: { lines: cmd.plan.transferLines.map((l) => ({ productId: l.productId, approvedQty: l.quantity })) },
      });

      // Passo 7 — quantidades atendidas e estado da requisição.
      for (const u of cmd.plan.lineUpdates) {
        await tx.requisitionLine.update({ where: { id: u.lineId }, data: { fulfilledQty: u.fulfilledQty, closedQty: u.closedQty } });
      }
      await tx.requisition.update({
        where: { id: s.id },
        data: { status: cmd.plan.status, balanceOpen: cmd.plan.balanceOpen, closedAt: cmd.plan.closed ? now : null },
      });
      await recordEvent(tx, {
        organizationId: s.organizationId,
        documentType: DOC,
        documentId: s.id,
        action: cmd.plan.status,
        userId: cmd.actorId,
        comment: cmd.comment,
        data: {
          transferId: transfer.id,
          transferNumber,
          lines: cmd.plan.transferLines.map((l) => ({ productId: l.productId, quantity: l.quantity })),
          balanceOpen: cmd.plan.balanceOpen,
        },
      });
      if (cmd.plan.status === 'PARTIALLY_FULFILLED' && !cmd.plan.balanceOpen) {
        await recordEvent(tx, { organizationId: s.organizationId, documentType: DOC, documentId: s.id, action: 'BALANCE_CLOSED', userId: cmd.actorId, comment: 'Saldo não atendido anulado no atendimento' });
      }
      return { transferId: transfer.id, transferNumber };
    });
  }

  async refuse(organizationId: string, id: string, actorId: string, reason: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM requisitions WHERE id = ${id}::uuid FOR UPDATE`;
      const fulfilled = await tx.requisitionLine.count({ where: { requisitionId: id, fulfilledQty: { gt: 0 } } });
      if (fulfilled) throw new RequisitionChangedError();
      const now = new Date();
      await transition(tx, organizationId, id, ['SUBMITTED', 'IN_ANALYSIS'], {
        status: 'REFUSED',
        refusedById: actorId,
        refusedAt: now,
        refusalReason: reason,
        closedAt: now,
        balanceOpen: false,
      });
      await recordEvent(tx, { organizationId, documentType: DOC, documentId: id, action: 'REFUSED', userId: actorId, comment: reason });
    });
  }

  async cancel(organizationId: string, id: string, actorId: string, reason: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM requisitions WHERE id = ${id}::uuid FOR UPDATE`;
      const fulfilled = await tx.requisitionLine.count({ where: { requisitionId: id, fulfilledQty: { gt: 0 } } });
      if (fulfilled) throw new RequisitionChangedError();
      const now = new Date();
      await transition(tx, organizationId, id, ['DRAFT', 'SUBMITTED', 'IN_ANALYSIS'], {
        status: 'CANCELLED',
        cancelledById: actorId,
        cancelledAt: now,
        cancellationReason: reason,
        closedAt: now,
        balanceOpen: false,
      });
      await recordEvent(tx, { organizationId, documentType: DOC, documentId: id, action: 'CANCELLED', userId: actorId, comment: reason });
    });
  }

  async closeBalance(state: RequisitionState, actorId: string, comment: string | null): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await lockAndVerify(tx, state);
      const closed = await applyCloseBalance(tx, state);
      await recordEvent(tx, { organizationId: state.organizationId, documentType: DOC, documentId: state.id, action: 'BALANCE_CLOSED', userId: actorId, comment, data: { closed } });
    });
  }

  async redirect(cmd: RedirectCommand): Promise<{ id: string; number: string }> {
    const s = cmd.state;
    return this.prisma.$transaction(async (tx) => {
      await lockAndVerify(tx, s);
      const lines = s.lines.map((l) => ({ ...l, remaining: remainingOf(l) })).filter((l) => l.remaining > 0);
      await applyCloseBalance(tx, s);

      // A2 — nova requisição (já submetida) ao outro ponto fornecedor com as linhas por atender.
      const number = await nextDocumentNumber(tx, {
        organizationId: s.organizationId,
        businessUnitId: cmd.requesting.businessUnitId,
        businessUnitCode: cmd.requesting.businessUnitCode,
        docType: 'REQ',
      });
      const now = new Date();
      const created = await tx.requisition.create({
        data: {
          organizationId: s.organizationId,
          number,
          status: 'SUBMITTED',
          priority: s.priority,
          requestingStockPointId: cmd.requesting.id,
          supplyingStockPointId: cmd.newSupplying.id,
          requestingBusinessUnitId: cmd.requesting.businessUnitId,
          supplyingBusinessUnitId: cmd.newSupplying.businessUnitId,
          neededBy: s.neededBy,
          justification: cmd.comment ?? `Saldo redirecionado da requisição ${s.number ?? ''}`,
          createdById: cmd.actorId,
          submittedAt: now,
          parentRequisitionId: s.id,
          lines: { create: lines.map((l, i) => ({ lineNo: i + 1, productId: l.productId, requestedQty: l.remaining, notes: l.notes })) },
        },
      });
      await recordEvent(tx, {
        organizationId: s.organizationId,
        documentType: DOC,
        documentId: s.id,
        action: 'REDIRECTED',
        userId: cmd.actorId,
        comment: `Saldo redirecionado para ${cmd.newSupplying.name} (${number})${cmd.comment ? ` — ${cmd.comment}` : ''}`,
        data: { requisitionId: created.id, number, supplyingStockPointId: cmd.newSupplying.id },
      });
      await recordEvent(tx, {
        organizationId: s.organizationId,
        documentType: DOC,
        documentId: created.id,
        action: 'CREATED_FROM_REDIRECT',
        userId: cmd.actorId,
        comment: `Saldo da requisição ${s.number ?? ''}`,
        data: { parentId: s.id },
      });
      await recordEvent(tx, { organizationId: s.organizationId, documentType: DOC, documentId: created.id, action: 'SUBMITTED', userId: cmd.actorId, data: { number } });
      return { id: created.id, number };
    });
  }
}

// ─── Auxiliares ──────────────────────────────────────────────────────────────

/** Transição condicional de estado: falha se outro utilizador mudou a requisição entretanto. */
async function transition(
  tx: Tx,
  organizationId: string,
  id: string,
  from: DbRequisitionStatus[],
  data: Prisma.RequisitionUncheckedUpdateManyInput,
): Promise<void> {
  const { count } = await tx.requisition.updateMany({ where: { id, organizationId, status: { in: from } }, data });
  if (count !== 1) throw new RequisitionChangedError();
}

/** Bloqueia a requisição e confirma que estado e quantidades não mudaram desde a leitura. */
async function lockAndVerify(tx: Tx, s: RequisitionState): Promise<void> {
  await tx.$queryRaw`SELECT id FROM requisitions WHERE id = ${s.id}::uuid FOR UPDATE`;
  const current = await tx.requisition.findFirst({ where: { id: s.id, organizationId: s.organizationId }, include: STATE_INCLUDE });
  if (!current || current.status !== s.status || current.balanceOpen !== s.balanceOpen) throw new RequisitionChangedError();
  const now = toState(current).lines;
  const same =
    now.length === s.lines.length &&
    now.every((l, i) => {
      const before = s.lines[i]!;
      return l.id === before.id && l.fulfilledQty === before.fulfilledQty && l.closedQty === before.closedQty;
    });
  if (!same) throw new RequisitionChangedError();
}

/** A2/A3 — anula o saldo por atender; a requisição fica Atendida Parcialmente e fechada. */
async function applyCloseBalance(tx: Tx, s: RequisitionState) {
  const updates = closeBalance(s.lines);
  for (const u of updates) {
    if (u.remaining > 0) await tx.requisitionLine.update({ where: { id: u.lineId }, data: { closedQty: u.closedQty } });
  }
  await tx.requisition.update({ where: { id: s.id }, data: { status: 'PARTIALLY_FULFILLED', balanceOpen: false, closedAt: new Date() } });
  return updates.filter((u) => u.remaining > 0).map((u) => ({ productId: u.productId, quantity: u.remaining }));
}

function startOfToday(): Date {
  const d = new Date();
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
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
    requisitionStockVisible: p.businessUnit.requisitionStockVisible,
    requisitionStockVisibleToOperators: p.businessUnit.requisitionStockVisibleToOperators,
  };
}

function pointRef(p: PointInfo): PointRef {
  return {
    id: p.id,
    code: p.code,
    name: p.name,
    businessUnitId: p.businessUnitId,
    businessUnitCode: p.businessUnitCode,
    businessUnitName: p.businessUnitName,
  };
}

function toLine(l: StateRecord['lines'][number]) {
  return {
    id: l.id,
    lineNo: l.lineNo,
    productId: l.productId,
    requestedQty: num(l.requestedQty),
    fulfilledQty: num(l.fulfilledQty),
    closedQty: num(l.closedQty),
    notes: l.notes,
  };
}

function toState(r: StateRecord): RequisitionState {
  return {
    id: r.id,
    organizationId: r.organizationId,
    status: r.status as RequisitionStatus,
    number: r.number,
    createdById: r.createdById,
    requestingStockPointId: r.requestingStockPointId,
    supplyingStockPointId: r.supplyingStockPointId,
    requestingBusinessUnitId: r.requestingBusinessUnitId,
    supplyingBusinessUnitId: r.supplyingBusinessUnitId,
    balanceOpen: r.balanceOpen,
    priority: r.priority,
    neededBy: r.neededBy,
    justification: r.justification,
    lines: r.lines.map(toLine),
  };
}
