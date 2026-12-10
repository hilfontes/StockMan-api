import { Injectable } from '@nestjs/common';
import { AdjustmentStatus as PrismaAdjustmentStatus, Prisma } from '@prisma/client';
import { DomainError } from '@/shared/domain/errors/domain.error';
import { InsufficientStockError } from '@/shared/domain/errors/stock.errors';
import { PrismaService } from '@/shared/infrastructure/database/prisma.service';
import { MovementInput, StockLedger, Tx, nextDocumentNumber, recordEvent, round } from '@/shared/infrastructure/stock/stock-ledger';
import { AdjustmentStatus, lotKey, outShortfalls } from '../domain/adjustment-policy';
import {
  AdjustmentDetailData,
  AdjustmentHeaderData,
  AdjustmentKpis,
  AdjustmentLineData,
  AdjustmentListFilter,
  AdjustmentListRow,
  AdjustmentPoint,
  AdjustmentProduct,
  AdjustmentState,
  IAdjustmentRepository,
  PointLot,
  ProductCandidate,
  StockSnapshot,
  SubmitCommand,
} from '../domain/adjustment-repository.interface';

const DOC = 'ADJUSTMENT' as const;
const num = (d: Prisma.Decimal | number | null | undefined) => (d === null || d === undefined ? 0 : Number(d));
const money = (n: number) => Math.round(n * 100) / 100;

/** O ajuste mudou de estado entretanto (outro utilizador atuou primeiro). */
class AdjustmentChangedError extends DomainError {
  constructor() {
    super('O ajuste foi alterado por outro utilizador. Atualize a página e tente novamente.', 'ADJUSTMENT_CHANGED', 409);
  }
}

const POINT_SELECT = {
  id: true,
  code: true,
  name: true,
  status: true,
  businessUnit: { select: { id: true, code: true, name: true, adjustmentAutoApproveLimit: true } },
} satisfies Prisma.StockPointSelect;

function toPoint(p: Prisma.StockPointGetPayload<{ select: typeof POINT_SELECT }>): AdjustmentPoint {
  return {
    id: p.id,
    code: p.code,
    name: p.name,
    active: p.status === 'ACTIVE',
    businessUnitId: p.businessUnit.id,
    businessUnitCode: p.businessUnit.code,
    businessUnitName: p.businessUnit.name,
    autoApproveLimit: num(p.businessUnit.adjustmentAutoApproveLimit),
  };
}

const PRODUCT_SELECT = {
  id: true,
  sku: true,
  name: true,
  status: true,
  tracksExpiry: true,
  costPrice: true,
  unitOfMeasure: { select: { code: true } },
} satisfies Prisma.ProductSelect;

function toProduct(p: Prisma.ProductGetPayload<{ select: typeof PRODUCT_SELECT }>): AdjustmentProduct {
  return {
    id: p.id,
    sku: p.sku,
    name: p.name,
    active: p.status === 'ACTIVE',
    tracksExpiry: p.tracksExpiry,
    costPrice: num(p.costPrice),
    unitCode: p.unitOfMeasure.code,
  };
}

type LotRecord = { id: string; stockPointId: string; productId: string; lotNumber: string; expiryDate: Date; quantity: Prisma.Decimal };
const toLot = (l: LotRecord): PointLot => ({
  id: l.id,
  stockPointId: l.stockPointId,
  productId: l.productId,
  lotNumber: l.lotNumber,
  expiryDate: l.expiryDate,
  quantity: num(l.quantity),
});

type AdjustmentRecord = Prisma.AdjustmentGetPayload<{ include: { lines: true } }>;

function toState(a: AdjustmentRecord): AdjustmentState {
  return {
    id: a.id,
    organizationId: a.organizationId,
    number: a.number,
    status: a.status,
    createdById: a.createdById,
    stockPointId: a.stockPointId,
    businessUnitId: a.businessUnitId,
    direction: a.direction,
    reason: a.reason,
    reasonDescription: a.reasonDescription,
    notes: a.notes,
    totalValue: num(a.totalValue),
    autoApproved: a.autoApproved,
    lines: [...a.lines]
      .sort((x, y) => x.lineNo - y.lineNo)
      .map((l) => ({
        id: l.id,
        lineNo: l.lineNo,
        productId: l.productId,
        lotNumber: l.lotNumber,
        expiryDate: l.expiryDate,
        quantity: num(l.quantity),
        unitCost: num(l.unitCost),
        notes: l.notes,
      })),
  };
}

const balanceKey = (stockPointId: string, productId: string) => `${stockPointId}|${productId}`;

@Injectable()
export class AdjustmentPrismaRepository implements IAdjustmentRepository {
  constructor(private readonly prisma: PrismaService) {}

  async points(organizationId: string, ids?: string[]): Promise<AdjustmentPoint[]> {
    const rows = await this.prisma.stockPoint.findMany({
      where: { organizationId, ...(ids ? { id: { in: ids } } : {}) },
      select: POINT_SELECT,
      orderBy: [{ businessUnit: { name: 'asc' } }, { name: 'asc' }],
    });
    return rows.map(toPoint);
  }

  async products(organizationId: string, ids: string[]): Promise<AdjustmentProduct[]> {
    if (!ids.length) return [];
    const rows = await this.prisma.product.findMany({ where: { organizationId, id: { in: [...new Set(ids)] } }, select: PRODUCT_SELECT });
    return rows.map(toProduct);
  }

  async productCandidates(input: { organizationId: string; stockPointId: string; search?: string; productIds?: string[] }): Promise<ProductCandidate[]> {
    const where: Prisma.ProductWhereInput = { organizationId: input.organizationId };
    if (input.productIds?.length) {
      where.id = { in: input.productIds };
    } else if (input.search) {
      const s = input.search.trim();
      where.status = 'ACTIVE';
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
      select: { ...PRODUCT_SELECT, barcodes: { select: { code: true } }, packagings: { select: { name: true, factor: true } } },
    });
    const ids = products.map((p) => p.id);
    const [stock, lots] = await Promise.all([
      this.stock(input.stockPointId, ids),
      ids.length
        ? this.prisma.stockLot.findMany({
            where: { stockPointId: input.stockPointId, productId: { in: ids }, quantity: { gt: 0 } },
            orderBy: [{ expiryDate: 'asc' }, { lotNumber: 'asc' }],
          })
        : Promise.resolve([]),
    ]);
    return products.map((p) => ({
      ...toProduct(p),
      barcodes: p.barcodes.map((b) => b.code),
      packagings: p.packagings.map((k) => ({ name: k.name, factor: num(k.factor) })),
      stock: stock.get(p.id) ?? { quantity: 0, reserved: 0 },
      lots: lots.filter((l) => l.productId === p.id).map(toLot),
    }));
  }

  async lotsByIds(organizationId: string, ids: string[]): Promise<PointLot[]> {
    if (!ids.length) return [];
    const rows = await this.prisma.stockLot.findMany({ where: { organizationId, id: { in: ids } } });
    return rows.map(toLot);
  }

  async pointLots(stockPointId: string, productIds: string[]): Promise<PointLot[]> {
    if (!productIds.length) return [];
    const rows = await this.prisma.stockLot.findMany({ where: { stockPointId, productId: { in: [...new Set(productIds)] } } });
    return rows.map(toLot);
  }

  async stock(stockPointId: string, productIds: string[]): Promise<Map<string, StockSnapshot>> {
    if (!productIds.length) return new Map();
    const rows = await this.prisma.stockBalance.findMany({
      where: { stockPointId, productId: { in: [...new Set(productIds)] } },
      select: { productId: true, quantity: true, reserved: true },
    });
    return new Map(rows.map((r) => [r.productId, { quantity: num(r.quantity), reserved: num(r.reserved) }]));
  }

  async find(organizationId: string, id: string): Promise<AdjustmentState | null> {
    const a = await this.prisma.adjustment.findFirst({ where: { id, organizationId }, include: { lines: true } });
    return a ? toState(a) : null;
  }

  async detail(organizationId: string, id: string): Promise<AdjustmentDetailData | null> {
    const a = await this.prisma.adjustment.findFirst({ where: { id, organizationId }, include: { lines: true, stockPoint: { select: POINT_SELECT } } });
    if (!a) return null;
    const [events, movements] = await Promise.all([
      this.prisma.documentEvent.findMany({ where: { organizationId, documentType: DOC, documentId: id }, orderBy: { createdAt: 'asc' } }),
      this.prisma.stockMovement.findMany({
        where: { organizationId, documentType: DOC, documentId: id },
        orderBy: { createdAt: 'asc' },
        select: { id: true, productId: true, lotNumber: true, direction: true, quantity: true, balanceAfter: true, createdAt: true },
      }),
    ]);
    const userIds = [a.createdById, a.approvedById, a.rejectedById, a.cancelledById, ...events.map((e) => e.userId)].filter((x): x is string => !!x);
    const users = new Map(
      (await this.prisma.user.findMany({ where: { id: { in: [...new Set(userIds)] } }, select: { id: true, name: true } })).map((u) => [u.id, u]),
    );
    const u = (uid: string | null) => (uid ? (users.get(uid) ?? null) : null);
    return {
      adjustment: {
        ...toState(a),
        createdAt: a.createdAt,
        submittedAt: a.submittedAt,
        approvedAt: a.approvedAt,
        rejectedAt: a.rejectedAt,
        rejectionReason: a.rejectionReason,
        cancelledAt: a.cancelledAt,
        users: { createdBy: u(a.createdById), approvedBy: u(a.approvedById), rejectedBy: u(a.rejectedById), cancelledBy: u(a.cancelledById) },
      },
      point: toPoint(a.stockPoint),
      events: events.map((e) => ({ id: e.id, action: e.action, user: u(e.userId), comment: e.comment, data: e.data, createdAt: e.createdAt })),
      movements: movements.map((m) => ({
        id: m.id,
        productId: m.productId,
        lotNumber: m.lotNumber,
        direction: m.direction,
        quantity: num(m.quantity),
        balanceAfter: num(m.balanceAfter),
        createdAt: m.createdAt,
      })),
    };
  }

  private where(f: AdjustmentListFilter, withStatuses = true): Prisma.AdjustmentWhereInput {
    const and: Prisma.AdjustmentWhereInput[] = [{ organizationId: f.organizationId, stockPointId: { in: f.scopeIds } }];
    if (withStatuses && f.statuses) and.push({ status: { in: f.statuses as PrismaAdjustmentStatus[] } });
    if (f.direction) and.push({ direction: f.direction });
    if (f.reason) and.push({ reason: f.reason });
    if (f.from) and.push({ createdAt: { gte: f.from } });
    if (f.to) and.push({ createdAt: { lte: f.to } });
    if (f.search) {
      const s = f.search.trim();
      and.push({
        OR: [
          { number: { contains: s, mode: 'insensitive' } },
          { lines: { some: { product: { OR: [{ name: { contains: s, mode: 'insensitive' } }, { sku: { contains: s, mode: 'insensitive' } }] } } } },
          { lines: { some: { lotNumber: { contains: s, mode: 'insensitive' } } } },
        ],
      });
    }
    return { AND: and };
  }

  async list(f: AdjustmentListFilter): Promise<{ items: AdjustmentListRow[]; total: number }> {
    if (!f.scopeIds.length) return { items: [], total: 0 };
    const where = this.where(f);
    const [rows, total] = await Promise.all([
      this.prisma.adjustment.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: (f.page - 1) * f.pageSize,
        take: f.pageSize,
        include: {
          stockPoint: { select: { id: true, code: true, name: true, businessUnit: { select: { name: true } } } },
          lines: { select: { quantity: true, unitCost: true } },
        },
      }),
      this.prisma.adjustment.count({ where }),
    ]);
    const users = new Map(
      (await this.prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.createdById))] } }, select: { id: true, name: true } })).map((u) => [
        u.id,
        u,
      ]),
    );
    return {
      total,
      items: rows.map((a) => {
        const totalQty = a.lines.reduce((s, l) => s + num(l.quantity), 0);
        const computed = a.lines.reduce((s, l) => s + num(l.quantity) * num(l.unitCost), 0);
        return {
          id: a.id,
          number: a.number,
          status: a.status,
          direction: a.direction,
          reason: a.reason,
          reasonDescription: a.reasonDescription,
          businessUnitId: a.businessUnitId,
          createdById: a.createdById,
          stockPoint: { id: a.stockPoint.id, code: a.stockPoint.code, name: a.stockPoint.name, businessUnitName: a.stockPoint.businessUnit.name },
          createdBy: users.get(a.createdById) ?? { id: a.createdById, name: '—' },
          lineCount: a.lines.length,
          totalQty: round(totalQty),
          totalValue: a.status === 'DRAFT' ? money(computed) : num(a.totalValue),
          autoApproved: a.autoApproved,
          createdAt: a.createdAt,
          submittedAt: a.submittedAt,
          approvedAt: a.approvedAt,
          rejectedAt: a.rejectedAt,
        };
      }),
    };
  }

  async statusCounts(f: AdjustmentListFilter): Promise<Partial<Record<AdjustmentStatus, number>>> {
    if (!f.scopeIds.length) return {};
    const rows = await this.prisma.adjustment.groupBy({ by: ['status'], where: this.where(f, false), _count: { _all: true } });
    return Object.fromEntries(rows.map((r) => [r.status, r._count._all]));
  }

  async kpis(organizationId: string, scopeIds: string[], monthStart: Date): Promise<AdjustmentKpis> {
    if (!scopeIds.length) return { pending: { count: 0, value: 0 }, approvedThisMonth: { count: 0, value: 0 }, rejectedThisMonth: 0 };
    const base = { organizationId, stockPointId: { in: scopeIds } };
    const [pending, approved, rejected] = await Promise.all([
      this.prisma.adjustment.aggregate({ where: { ...base, status: 'SUBMITTED' }, _count: { _all: true }, _sum: { totalValue: true } }),
      this.prisma.adjustment.aggregate({
        where: { ...base, status: 'APPROVED', approvedAt: { gte: monthStart } },
        _count: { _all: true },
        _sum: { totalValue: true },
      }),
      this.prisma.adjustment.count({ where: { ...base, status: 'REJECTED', rejectedAt: { gte: monthStart } } }),
    ]);
    return {
      pending: { count: pending._count._all, value: num(pending._sum.totalValue) },
      approvedThisMonth: { count: approved._count._all, value: num(approved._sum.totalValue) },
      rejectedThisMonth: rejected,
    };
  }

  async create(organizationId: string, actorId: string, header: AdjustmentHeaderData, lines: AdjustmentLineData[], totalValue: number): Promise<string> {
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.adjustment.create({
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

  async update(organizationId: string, id: string, actorId: string, header: AdjustmentHeaderData, lines: AdjustmentLineData[], totalValue: number): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.adjustment.updateMany({ where: { id, organizationId, status: 'DRAFT' }, data: { ...header, totalValue } });
      if (count !== 1) throw new AdjustmentChangedError();
      await tx.adjustmentLine.deleteMany({ where: { adjustmentId: id } });
      await tx.adjustmentLine.createMany({ data: lines.map((l, i) => ({ ...l, lineNo: i + 1, adjustmentId: id })) });
      await recordEvent(tx, { organizationId, documentType: DOC, documentId: id, action: 'UPDATED', userId: actorId, data: { lines: lines.length, totalValue } });
    });
  }

  async deleteDraft(organizationId: string, id: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.adjustment.deleteMany({ where: { id, organizationId, status: 'DRAFT', number: null } });
      if (count !== 1) throw new AdjustmentChangedError();
      // O rascunho nunca foi submetido: a linha temporal desaparece com ele (a auditoria mantém o registo).
      await tx.documentEvent.deleteMany({ where: { organizationId, documentType: DOC, documentId: id } });
    });
  }

  async submit(cmd: SubmitCommand): Promise<{ number: string; status: AdjustmentStatus }> {
    const a = cmd.adjustment;
    return this.prisma.$transaction(
      async (tx) => {
        const number = await nextDocumentNumber(tx, {
          organizationId: a.organizationId,
          businessUnitId: cmd.point.businessUnitId,
          businessUnitCode: cmd.point.businessUnitCode,
          docType: 'AJS',
        });
        const now = new Date();
        const status: AdjustmentStatus = cmd.autoApprove ? 'APPROVED' : 'SUBMITTED';
        const { count } = await tx.adjustment.updateMany({
          where: { id: a.id, organizationId: a.organizationId, status: 'DRAFT' },
          data: {
            number,
            status,
            totalValue: cmd.totalValue,
            submittedAt: now,
            ...(cmd.autoApprove ? { autoApproved: true, approvedAt: now } : {}),
          },
        });
        if (count !== 1) throw new AdjustmentChangedError();
        for (const l of a.lines) {
          await tx.adjustmentLine.update({
            where: { id: l.id },
            data: { unitCost: cmd.unitCosts.find((c) => c.lineId === l.id)?.unitCost ?? l.unitCost, expiryDate: l.expiryDate },
          });
        }
        await recordEvent(tx, {
          organizationId: a.organizationId,
          documentType: DOC,
          documentId: a.id,
          action: 'SUBMITTED',
          userId: cmd.actorId,
          data: { number, totalValue: cmd.totalValue },
        });
        if (cmd.autoApprove) {
          await this.apply(tx, { ...a, number }, number, cmd.actorId);
          await recordEvent(tx, {
            organizationId: a.organizationId,
            documentType: DOC,
            documentId: a.id,
            action: 'AUTO_APPROVED',
            userId: null,
            comment: `Valor ${cmd.totalValue} abaixo do limite de auto-aprovação da UN (${cmd.point.autoApproveLimit})`,
            data: { totalValue: cmd.totalValue, limit: cmd.point.autoApproveLimit },
          });
        }
        return { number, status };
      },
      { timeout: 20_000 },
    );
  }

  async approve(a: AdjustmentState, actorId: string): Promise<void> {
    await this.prisma.$transaction(
      async (tx) => {
        const { count } = await tx.adjustment.updateMany({
          where: { id: a.id, organizationId: a.organizationId, status: 'SUBMITTED' },
          data: { status: 'APPROVED', approvedById: actorId, approvedAt: new Date() },
        });
        if (count !== 1) throw new AdjustmentChangedError();
        await this.apply(tx, a, a.number ?? '', actorId, true);
        await recordEvent(tx, { organizationId: a.organizationId, documentType: DOC, documentId: a.id, action: 'APPROVED', userId: actorId, data: { totalValue: a.totalValue } });
      },
      { timeout: 20_000 },
    );
  }

  /**
   * UC-S09 7 / A2 — aplica o ajuste ao stock pelo StockLedger. As linhas de saldo são bloqueadas
   * e o disponível (físico − reservado, e quantidade do lote) é revalidado antes dos movimentos.
   */
  private async apply(tx: Tx, a: AdjustmentState, number: string, actorId: string, approving = false): Promise<void> {
    const productIds = [...new Set(a.lines.map((l) => l.productId))];
    const locked = await StockLedger.lock(
      tx,
      a.organizationId,
      productIds.map((productId) => ({ stockPointId: a.stockPointId, productId })),
    );
    if (a.direction === 'OUT') {
      const balances = new Map(productIds.map((pid) => [pid, locked.get(balanceKey(a.stockPointId, pid)) ?? { quantity: 0, reserved: 0 }]));
      const lots = await tx.stockLot.findMany({ where: { stockPointId: a.stockPointId, productId: { in: productIds } } });
      const shortfalls = outShortfalls(a.stockPointId, a.lines, balances, new Map(lots.map((l) => [lotKey(l.productId, l.lotNumber), num(l.quantity)])));
      if (shortfalls.length) {
        throw new InsufficientStockError(
          shortfalls,
          approving
            ? `O stock disponível mudou desde a submissão: ${shortfalls.length} linha(s) sem quantidade suficiente. Rejeite o ajuste ou peça um novo com as quantidades corretas.`
            : undefined,
        );
      }
    }
    const movements: MovementInput[] = a.lines.map((l) => ({
      organizationId: a.organizationId,
      stockPointId: a.stockPointId,
      productId: l.productId,
      type: 'ADJUSTMENT',
      direction: a.direction,
      quantity: l.quantity,
      unitCost: l.unitCost,
      documentType: DOC,
      documentId: a.id,
      documentNumber: number,
      userId: actorId,
      lot: l.lotNumber && l.expiryDate ? { lotNumber: l.lotNumber, expiryDate: l.expiryDate } : null,
      notes: l.notes,
    }));
    await StockLedger.move(tx, movements);
  }

  async reject(organizationId: string, id: string, actorId: string, reason: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.adjustment.updateMany({
        where: { id, organizationId, status: 'SUBMITTED' },
        data: { status: 'REJECTED', rejectedById: actorId, rejectedAt: new Date(), rejectionReason: reason },
      });
      if (count !== 1) throw new AdjustmentChangedError();
      await recordEvent(tx, { organizationId, documentType: DOC, documentId: id, action: 'REJECTED', userId: actorId, comment: reason });
    });
  }

  async cancel(organizationId: string, id: string, from: AdjustmentStatus, actorId: string, reason: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.adjustment.updateMany({
        where: { id, organizationId, status: from as PrismaAdjustmentStatus },
        data: { status: 'CANCELLED', cancelledById: actorId, cancelledAt: new Date() },
      });
      if (count !== 1) throw new AdjustmentChangedError();
      await recordEvent(tx, { organizationId, documentType: DOC, documentId: id, action: 'CANCELLED', userId: actorId, comment: reason });
    });
  }
}
