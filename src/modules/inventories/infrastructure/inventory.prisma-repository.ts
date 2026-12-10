import { Injectable } from '@nestjs/common';
import { InventoryStatus as PrismaInventoryStatus, Prisma, UserRole } from '@prisma/client';
import { PrismaService } from '@/shared/infrastructure/database/prisma.service';
import { MovementInput, StockLedger, Tx, nextDocumentNumber, recordEvent } from '@/shared/infrastructure/stock/stock-ledger';
import { InventoryChangedError, InventoryConflict, InventoryOverlapError } from '../domain/inventory.errors';
import {
  COUNTER_ROLES,
  InventoryStatus,
  LotStock,
  OPEN_STATUSES,
  UncountedPolicy,
  adjustmentOf,
  snapshotQty,
} from '../domain/inventory-policy';
import {
  AddLineCommand,
  CreateInventoryCommand,
  IInventoryRepository,
  InventoryDetailData,
  InventoryKpis,
  InventoryListFilter,
  InventoryListRow,
  InventoryPoint,
  InventoryProduct,
  InventoryState,
  RegularizeCommand,
  UserRef,
} from '../domain/inventory-repository.interface';

const DOC = 'INVENTORY' as const;
const LONG_TX = { timeout: 60_000, maxWait: 10_000 };
const num = (d: Prisma.Decimal | number | null | undefined) => (d === null || d === undefined ? 0 : Number(d));
const numOrNull = (d: Prisma.Decimal | null | undefined) => (d === null || d === undefined ? null : Number(d));
const OPEN = OPEN_STATUSES as PrismaInventoryStatus[];

const POINT_SELECT = {
  id: true,
  code: true,
  name: true,
  status: true,
  businessUnit: { select: { id: true, code: true, name: true, currency: true, inventoryApprovalLimit: true, inventoryTolerancePct: true } },
} satisfies Prisma.StockPointSelect;

function toPoint(p: Prisma.StockPointGetPayload<{ select: typeof POINT_SELECT }>): InventoryPoint {
  return {
    id: p.id,
    code: p.code,
    name: p.name,
    active: p.status === 'ACTIVE',
    businessUnitId: p.businessUnit.id,
    businessUnitCode: p.businessUnit.code,
    businessUnitName: p.businessUnit.name,
    currency: p.businessUnit.currency,
    approvalLimit: num(p.businessUnit.inventoryApprovalLimit),
    tolerancePct: p.businessUnit.inventoryTolerancePct,
  };
}

type InventoryRecord = Prisma.InventoryGetPayload<{ include: { lines: true; counters: true } }>;

function toState(r: InventoryRecord): InventoryState {
  return {
    id: r.id,
    organizationId: r.organizationId,
    number: r.number,
    status: r.status,
    type: r.type,
    stockPointId: r.stockPointId,
    businessUnitId: r.businessUnitId,
    description: r.description,
    plannedDate: r.plannedDate,
    blindCount: r.blindCount,
    blockMovements: r.blockMovements,
    categoryIds: r.categoryIds,
    cyclicCount: r.cyclicCount,
    uncountedPolicy: r.uncountedPolicy,
    createdById: r.createdById,
    counterIds: r.counters.map((c) => c.userId),
    lines: [...r.lines]
      .sort((a, b) => a.lineNo - b.lineNo)
      .map((l) => ({
        id: l.id,
        lineNo: l.lineNo,
        productId: l.productId,
        lotNumber: l.lotNumber,
        expiryDate: l.expiryDate,
        systemQty: numOrNull(l.systemQty),
        countedQty: numOrNull(l.countedQty),
        countedById: l.countedById,
        countedAt: l.countedAt,
        recount: l.recount,
        recountNo: l.recountNo,
        unexpected: l.unexpected,
        unitCost: numOrNull(l.unitCost),
        reason: l.reason,
        adjustedQty: numOrNull(l.adjustedQty),
      })),
  };
}

/** Serializa operações concorrentes sobre inventários do mesmo ponto (regra 1). */
async function lockPoint(tx: Tx, stockPointId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`inventory:${stockPointId}`}))`;
}

async function conflictsTx(tx: Tx, organizationId: string, stockPointId: string, productIds: string[], excludeId?: string): Promise<InventoryConflict[]> {
  if (!productIds.length) return [];
  const rows = await tx.inventoryLine.findMany({
    where: {
      productId: { in: [...new Set(productIds)] },
      inventory: { organizationId, stockPointId, status: { in: OPEN }, ...(excludeId ? { id: { not: excludeId } } : {}) },
    },
    distinct: ['inventoryId', 'productId'],
    select: { productId: true, product: { select: { name: true } }, inventory: { select: { id: true, number: true } } },
  });
  return rows.map((r) => ({ productId: r.productId, productName: r.product.name, inventoryId: r.inventory.id, inventoryNumber: r.inventory.number }));
}

async function assertNoConflicts(tx: Tx, organizationId: string, stockPointId: string, productIds: string[], excludeId?: string): Promise<void> {
  const conflicts = await conflictsTx(tx, organizationId, stockPointId, productIds, excludeId);
  if (conflicts.length) throw new InventoryOverlapError(conflicts);
}

async function stockAtTx(tx: Tx, organizationId: string, stockPointId: string, productIds: string[]) {
  const ids = [...new Set(productIds)];
  if (!ids.length) return { balances: new Map<string, number>(), lots: [] as LotStock[] };
  const [balances, lots] = await Promise.all([
    tx.stockBalance.findMany({ where: { organizationId, stockPointId, productId: { in: ids } }, select: { productId: true, quantity: true } }),
    tx.stockLot.findMany({
      where: { organizationId, stockPointId, productId: { in: ids } },
      select: { productId: true, lotNumber: true, expiryDate: true, quantity: true },
    }),
  ]);
  return {
    balances: new Map(balances.map((b) => [b.productId, num(b.quantity)])),
    lots: lots.map((l) => ({ productId: l.productId, lotNumber: l.lotNumber, expiryDate: l.expiryDate, quantity: num(l.quantity) })),
  };
}

/** Garante a transição de estado (e bloqueia a linha do inventário até ao fim da transação). */
async function transition(tx: Tx, inv: InventoryState, from: InventoryStatus | InventoryStatus[], data: Prisma.InventoryUncheckedUpdateManyInput): Promise<void> {
  const statuses = (Array.isArray(from) ? from : [from]) as PrismaInventoryStatus[];
  const { count } = await tx.inventory.updateMany({ where: { id: inv.id, organizationId: inv.organizationId, status: { in: statuses } }, data });
  if (count !== 1) throw new InventoryChangedError();
}

@Injectable()
export class InventoryPrismaRepository implements IInventoryRepository {
  constructor(private readonly prisma: PrismaService) {}

  async point(organizationId: string, id: string): Promise<InventoryPoint | null> {
    const p = await this.prisma.stockPoint.findFirst({ where: { id, organizationId }, select: POINT_SELECT });
    return p ? toPoint(p) : null;
  }

  async products(organizationId: string, ids: string[]): Promise<InventoryProduct[]> {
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
        category: { select: { name: true } },
        barcodes: { select: { code: true } },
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
      categoryName: p.category.name,
      barcodes: p.barcodes.map((b) => b.code),
    }));
  }

  async categoryTree(organizationId: string, ids: string[]): Promise<string[]> {
    const all = await this.prisma.category.findMany({ where: { organizationId }, select: { id: true, parentId: true } });
    const children = new Map<string, string[]>();
    for (const c of all) if (c.parentId) children.set(c.parentId, [...(children.get(c.parentId) ?? []), c.id]);
    const known = new Set(all.map((c) => c.id));
    const result = new Set<string>();
    const queue = ids.filter((id) => known.has(id));
    while (queue.length) {
      const id = queue.shift()!;
      if (result.has(id)) continue;
      result.add(id);
      queue.push(...(children.get(id) ?? []));
    }
    return [...result];
  }

  async pointProductIds(organizationId: string, stockPointId: string, categoryIds?: string[]): Promise<string[]> {
    const rows = await this.prisma.stockBalance.findMany({
      where: {
        organizationId,
        stockPointId,
        product: { status: 'ACTIVE', ...(categoryIds ? { categoryId: { in: categoryIds } } : {}) },
      },
      select: { productId: true },
    });
    return rows.map((r) => r.productId);
  }

  async cyclicProductIds(organizationId: string, stockPointId: string, count: number, excludeProductIds: string[]): Promise<string[]> {
    const rows = await this.prisma.stockBalance.findMany({
      where: {
        organizationId,
        stockPointId,
        product: { status: 'ACTIVE' },
        ...(excludeProductIds.length ? { productId: { notIn: excludeProductIds } } : {}),
      },
      orderBy: [{ lastCountedAt: { sort: 'asc', nulls: 'first' } }, { lastMovementAt: { sort: 'desc', nulls: 'last' } }, { productId: 'asc' }],
      take: count,
      select: { productId: true },
    });
    return rows.map((r) => r.productId);
  }

  stockAt(organizationId: string, stockPointId: string, productIds: string[]) {
    return stockAtTx(this.prisma, organizationId, stockPointId, productIds);
  }

  openConflicts(organizationId: string, stockPointId: string, productIds: string[], excludeInventoryId?: string): Promise<InventoryConflict[]> {
    return conflictsTx(this.prisma, organizationId, stockPointId, productIds, excludeInventoryId);
  }

  async eligibleCounters(organizationId: string, point: InventoryPoint) {
    const rows = await this.prisma.user.findMany({
      where: {
        organizationId,
        status: 'ACTIVE',
        role: { in: COUNTER_ROLES as UserRole[] },
        OR: [
          { role: 'SUPER_ADMIN' },
          {
            businessUnitId: point.businessUnitId,
            OR: [{ allStockPoints: true }, { stockPoints: { some: { stockPointId: point.id } } }],
          },
        ],
      },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, email: true, role: true },
    });
    return rows;
  }

  async find(organizationId: string, id: string): Promise<InventoryState | null> {
    const r = await this.prisma.inventory.findFirst({ where: { id, organizationId }, include: { lines: true, counters: true } });
    return r ? toState(r) : null;
  }

  async detail(organizationId: string, id: string): Promise<InventoryDetailData | null> {
    const r = await this.prisma.inventory.findFirst({
      where: { id, organizationId },
      include: { lines: true, counters: true, stockPoint: { select: POINT_SELECT } },
    });
    if (!r) return null;
    const [events, categories] = await Promise.all([
      this.prisma.documentEvent.findMany({ where: { organizationId, documentType: DOC, documentId: id }, orderBy: { createdAt: 'asc' } }),
      r.categoryIds.length
        ? this.prisma.category.findMany({ where: { organizationId, id: { in: r.categoryIds } }, select: { id: true, name: true }, orderBy: { name: 'asc' } })
        : Promise.resolve([]),
    ]);
    const userIds = [
      r.createdById,
      r.startedById,
      r.countClosedById,
      r.approvalRequestedById,
      r.approvedById,
      r.regularizedById,
      r.cancelledById,
      ...r.counters.map((c) => c.userId),
      ...r.lines.map((l) => l.countedById),
      ...events.map((e) => e.userId),
    ].filter((x): x is string => !!x);
    const users = new Map(
      (await this.prisma.user.findMany({ where: { id: { in: [...new Set(userIds)] }, organizationId }, select: { id: true, name: true } })).map((u) => [u.id, u]),
    );
    const u = (uid: string | null): UserRef | null => (uid ? (users.get(uid) ?? null) : null);
    const lineUsers: Record<string, UserRef> = {};
    for (const l of r.lines) {
      const user = u(l.countedById);
      if (user) lineUsers[user.id] = user;
    }
    return {
      inventory: {
        ...toState(r),
        approvalComment: r.approvalComment,
        cancellationReason: r.cancellationReason,
        differenceValue: numOrNull(r.differenceValue),
        createdAt: r.createdAt,
        startedAt: r.startedAt,
        countClosedAt: r.countClosedAt,
        approvalRequestedAt: r.approvalRequestedAt,
        approvedAt: r.approvedAt,
        regularizedAt: r.regularizedAt,
        cancelledAt: r.cancelledAt,
        users: {
          createdBy: u(r.createdById),
          startedBy: u(r.startedById),
          countClosedBy: u(r.countClosedById),
          approvalRequestedBy: u(r.approvalRequestedById),
          approvedBy: u(r.approvedById),
          regularizedBy: u(r.regularizedById),
          cancelledBy: u(r.cancelledById),
        },
      },
      point: toPoint(r.stockPoint),
      counters: r.counters.map((c) => u(c.userId)).filter((x): x is UserRef => !!x),
      categories,
      lineUsers,
      events: events.map((e) => ({ id: e.id, action: e.action, user: u(e.userId), comment: e.comment, data: e.data, createdAt: e.createdAt })),
    };
  }

  private where(f: InventoryListFilter, withStatuses = true): Prisma.InventoryWhereInput {
    const and: Prisma.InventoryWhereInput[] = [{ organizationId: f.organizationId, stockPointId: { in: f.scopeIds } }];
    if (withStatuses && f.statuses) and.push({ status: { in: f.statuses as PrismaInventoryStatus[] } });
    if (f.type) and.push({ type: f.type });
    if (f.from || f.to) {
      const range = { ...(f.from ? { gte: f.from } : {}), ...(f.to ? { lt: f.to } : {}) };
      // Data prevista; sem data prevista, a data de criação.
      and.push({ OR: [{ plannedDate: range }, { plannedDate: null, createdAt: range }] });
    }
    if (f.search) {
      const s = f.search.trim();
      and.push({ OR: [{ number: { contains: s, mode: 'insensitive' } }, { description: { contains: s, mode: 'insensitive' } }] });
    }
    return { AND: and };
  }

  async list(f: InventoryListFilter): Promise<{ items: InventoryListRow[]; total: number }> {
    if (!f.scopeIds.length) return { items: [], total: 0 };
    const where = this.where(f);
    const [rows, total] = await Promise.all([
      this.prisma.inventory.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: (f.page - 1) * f.pageSize,
        take: f.pageSize,
        include: {
          stockPoint: { select: { id: true, code: true, name: true, businessUnit: { select: { name: true } } } },
          _count: { select: { lines: true } },
        },
      }),
      this.prisma.inventory.count({ where }),
    ]);
    const counted = rows.length
      ? await this.prisma.inventoryLine.groupBy({
          by: ['inventoryId'],
          where: { inventoryId: { in: rows.map((r) => r.id) }, countedQty: { not: null } },
          _count: { _all: true },
        })
      : [];
    const countedMap = new Map(counted.map((c) => [c.inventoryId, c._count._all]));
    return {
      total,
      items: rows.map((r) => ({
        id: r.id,
        number: r.number,
        status: r.status,
        type: r.type,
        description: r.description,
        plannedDate: r.plannedDate,
        createdAt: r.createdAt,
        regularizedAt: r.regularizedAt,
        businessUnitId: r.businessUnitId,
        blindCount: r.blindCount,
        blockMovements: r.blockMovements,
        stockPoint: { id: r.stockPoint.id, code: r.stockPoint.code, name: r.stockPoint.name, businessUnitName: r.stockPoint.businessUnit.name },
        lineCount: r._count.lines,
        countedCount: countedMap.get(r.id) ?? 0,
        differenceValue: numOrNull(r.differenceValue),
      })),
    };
  }

  async statusCounts(f: InventoryListFilter): Promise<Partial<Record<InventoryStatus, number>>> {
    if (!f.scopeIds.length) return {};
    const rows = await this.prisma.inventory.groupBy({ by: ['status'], where: this.where(f, false), _count: { _all: true } });
    return Object.fromEntries(rows.map((r) => [r.status, r._count._all]));
  }

  async kpis(organizationId: string, scopeIds: string[], monthStart: Date): Promise<InventoryKpis> {
    if (!scopeIds.length) return { open: 0, counting: 0, pendingApproval: 0, regularizedThisMonth: 0 };
    const base = { organizationId, stockPointId: { in: scopeIds } };
    const [groups, regularized] = await Promise.all([
      this.prisma.inventory.groupBy({ by: ['status'], where: { ...base, status: { in: OPEN } }, _count: { _all: true } }),
      this.prisma.inventory.count({ where: { ...base, status: 'REGULARIZED', regularizedAt: { gte: monthStart } } }),
    ]);
    const c = (s: InventoryStatus) => groups.find((g) => g.status === s)?._count._all ?? 0;
    return {
      open: groups.reduce((s, g) => s + g._count._all, 0),
      counting: c('COUNTING'),
      pendingApproval: c('PENDING_APPROVAL'),
      regularizedThisMonth: regularized,
    };
  }

  // ─── Comandos ───────────────────────────────────────────────────────────────

  async create(cmd: CreateInventoryCommand): Promise<{ id: string; number: string }> {
    const { organizationId, point } = cmd;
    return this.prisma.$transaction(async (tx) => {
      await lockPoint(tx, point.id);
      await assertNoConflicts(tx, organizationId, point.id, cmd.lines.map((l) => l.productId));
      // Passo 3 — número atribuído na criação.
      const number = await nextDocumentNumber(tx, {
        organizationId,
        businessUnitId: point.businessUnitId,
        businessUnitCode: point.businessUnitCode,
        docType: 'INV',
      });
      const created = await tx.inventory.create({
        data: {
          organizationId,
          number,
          status: 'DRAFT',
          createdById: cmd.actorId,
          ...cmd.header,
          lines: { createMany: { data: cmd.lines.map((l, i) => ({ ...l, lineNo: i + 1 })) } },
          counters: { createMany: { data: cmd.counterIds.map((userId) => ({ userId })) } },
        },
      });
      await recordEvent(tx, {
        organizationId,
        documentType: DOC,
        documentId: created.id,
        action: 'CREATED',
        userId: cmd.actorId,
        data: { number, type: cmd.header.type, lines: cmd.lines.length },
      });
      return { id: created.id, number };
    }, LONG_TX);
  }

  async update(id: string, cmd: CreateInventoryCommand): Promise<void> {
    const { organizationId, point } = cmd;
    await this.prisma.$transaction(async (tx) => {
      await lockPoint(tx, point.id);
      const { count } = await tx.inventory.updateMany({ where: { id, organizationId, status: 'DRAFT' }, data: { ...cmd.header } });
      if (count !== 1) throw new InventoryChangedError();
      await assertNoConflicts(tx, organizationId, point.id, cmd.lines.map((l) => l.productId), id);
      // A edição do rascunho regenera as linhas.
      await tx.inventoryLine.deleteMany({ where: { inventoryId: id } });
      await tx.inventoryLine.createMany({ data: cmd.lines.map((l, i) => ({ ...l, lineNo: i + 1, inventoryId: id })) });
      await tx.inventoryCounter.deleteMany({ where: { inventoryId: id } });
      await tx.inventoryCounter.createMany({ data: cmd.counterIds.map((userId) => ({ inventoryId: id, userId })) });
      await recordEvent(tx, { organizationId, documentType: DOC, documentId: id, action: 'UPDATED', userId: cmd.actorId, data: { lines: cmd.lines.length } });
    }, LONG_TX);
  }

  async start(inv: InventoryState, actorId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await transition(tx, inv, 'DRAFT', { status: 'COUNTING', startedAt: new Date(), startedById: actorId });
      const productIds = [...new Set(inv.lines.map((l) => l.productId))];
      const [stock, products] = await Promise.all([
        stockAtTx(tx, inv.organizationId, inv.stockPointId, productIds),
        tx.product.findMany({ where: { id: { in: productIds } }, select: { id: true, tracksExpiry: true, costPrice: true } }),
      ]);
      const byId = new Map(products.map((p) => [p.id, p]));
      // Passo 4 — snapshot das quantidades do sistema e do custo unitário.
      const ids: string[] = [];
      const qtys: number[] = [];
      const costs: number[] = [];
      for (const l of inv.lines) {
        const p = byId.get(l.productId);
        ids.push(l.id);
        qtys.push(snapshotQty(l, p?.tracksExpiry ?? false, stock.balances.get(l.productId) ?? 0, stock.lots));
        costs.push(num(p?.costPrice));
      }
      if (ids.length) {
        await tx.$executeRaw`
          UPDATE inventory_lines AS l SET "systemQty" = v.q, "unitCost" = v.c
          FROM unnest(${ids}::uuid[], ${qtys}::numeric[], ${costs}::numeric[]) AS v(id, q, c)
          WHERE l.id = v.id AND l."inventoryId" = ${inv.id}::uuid`;
      }
      await recordEvent(tx, {
        organizationId: inv.organizationId,
        documentType: DOC,
        documentId: inv.id,
        action: 'COUNT_STARTED',
        userId: actorId,
        data: { lines: ids.length, blockMovements: inv.blockMovements, blindCount: inv.blindCount },
      });
    }, LONG_TX);
  }

  async saveCounts(inv: InventoryState, actorId: string, counts: { lineId: string; countedQty: number | null }[]): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await transition(tx, inv, 'COUNTING', { updatedAt: new Date() });
      const now = new Date();
      for (const c of counts) {
        await tx.inventoryLine.updateMany({
          where: { id: c.lineId, inventoryId: inv.id },
          data:
            c.countedQty === null
              ? { countedQty: null, countedById: null, countedAt: null }
              : { countedQty: c.countedQty, countedById: actorId, countedAt: now },
        });
      }
    });
  }

  async addLine(cmd: AddLineCommand): Promise<string> {
    const inv = cmd.inventory;
    return this.prisma.$transaction(async (tx) => {
      await lockPoint(tx, inv.stockPointId);
      await transition(tx, inv, 'COUNTING', { updatedAt: new Date() });
      await assertNoConflicts(tx, inv.organizationId, inv.stockPointId, [cmd.product.id], inv.id);
      const stock = await stockAtTx(tx, inv.organizationId, inv.stockPointId, [cmd.product.id]);
      const last = await tx.inventoryLine.aggregate({ where: { inventoryId: inv.id }, _max: { lineNo: true } });
      const now = new Date();
      const line = await tx.inventoryLine.create({
        data: {
          inventoryId: inv.id,
          lineNo: (last._max.lineNo ?? 0) + 1,
          productId: cmd.product.id,
          lotNumber: cmd.lotNumber,
          expiryDate: cmd.expiryDate,
          // Passo 5.3 — quantidade do sistema no momento em que o produto é adicionado.
          systemQty: snapshotQty({ productId: cmd.product.id, lotNumber: cmd.lotNumber }, cmd.product.tracksExpiry, stock.balances.get(cmd.product.id) ?? 0, stock.lots),
          unitCost: cmd.product.costPrice,
          unexpected: true,
          recount: cmd.recount,
          ...(cmd.countedQty !== null ? { countedQty: cmd.countedQty, countedById: cmd.actorId, countedAt: now } : {}),
        },
      });
      await recordEvent(tx, {
        organizationId: inv.organizationId,
        documentType: DOC,
        documentId: inv.id,
        action: 'LINE_ADDED',
        userId: cmd.actorId,
        comment: `${cmd.product.sku} — ${cmd.product.name}${cmd.lotNumber ? ` (lote ${cmd.lotNumber})` : ''}`,
      });
      return line.id;
    });
  }

  async closeCount(inv: InventoryState, actorId: string, policy: UncountedPolicy, fills: { lineId: string; countedQty: number }[], differenceValue: number): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await transition(tx, inv, 'COUNTING', {
        status: 'REVIEW',
        countClosedAt: new Date(),
        countClosedById: actorId,
        uncountedPolicy: policy,
        differenceValue,
      });
      // A1 — linhas não contadas: quantidade do sistema ou zero (sem "contado por").
      for (const f of fills) {
        await tx.inventoryLine.updateMany({ where: { id: f.lineId, inventoryId: inv.id, countedQty: null }, data: { countedQty: f.countedQty } });
      }
      await tx.inventoryLine.updateMany({ where: { inventoryId: inv.id, recount: true }, data: { recount: false } });
      await recordEvent(tx, {
        organizationId: inv.organizationId,
        documentType: DOC,
        documentId: inv.id,
        action: 'COUNT_CLOSED',
        userId: actorId,
        data: { uncountedPolicy: policy, uncounted: fills.length, differenceValue },
      });
    });
  }

  async requestRecount(inv: InventoryState, actorId: string, lineIds: string[]): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await transition(tx, inv, 'REVIEW', { status: 'COUNTING', differenceValue: null, approvalComment: null });
      await tx.inventoryLine.updateMany({
        where: { inventoryId: inv.id, id: { in: lineIds } },
        data: { recount: true, recountNo: { increment: 1 }, countedQty: null, countedById: null, countedAt: null, reason: null },
      });
      await recordEvent(tx, {
        organizationId: inv.organizationId,
        documentType: DOC,
        documentId: inv.id,
        action: 'RECOUNT_REQUESTED',
        userId: actorId,
        data: { lines: lineIds.length },
      });
    });
  }

  private async writeReasons(tx: Tx, inventoryId: string, reasons: Map<string, string>): Promise<void> {
    await tx.inventoryLine.updateMany({ where: { inventoryId }, data: { reason: null } });
    for (const [lineId, reason] of reasons) {
      await tx.inventoryLine.updateMany({ where: { id: lineId, inventoryId }, data: { reason } });
    }
  }

  async requestApproval(inv: InventoryState, actorId: string, reasons: Map<string, string>, differenceValue: number): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await transition(tx, inv, 'REVIEW', {
        status: 'PENDING_APPROVAL',
        approvalRequestedAt: new Date(),
        approvalRequestedById: actorId,
        approvalComment: null,
        differenceValue,
      });
      await this.writeReasons(tx, inv.id, reasons);
      await recordEvent(tx, {
        organizationId: inv.organizationId,
        documentType: DOC,
        documentId: inv.id,
        action: 'APPROVAL_REQUESTED',
        userId: actorId,
        data: { differenceValue },
      });
    });
  }

  async returnToReview(inv: InventoryState, actorId: string, comment: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await transition(tx, inv, 'PENDING_APPROVAL', { status: 'REVIEW', approvalComment: comment });
      await recordEvent(tx, { organizationId: inv.organizationId, documentType: DOC, documentId: inv.id, action: 'RETURNED', userId: actorId, comment });
    });
  }

  async regularize(cmd: RegularizeCommand): Promise<{ movements: number }> {
    const inv = cmd.inventory;
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      await transition(tx, inv, cmd.from, {
        status: 'REGULARIZED',
        regularizedAt: now,
        regularizedById: cmd.actorId,
        differenceValue: cmd.differenceValue,
        ...(cmd.from === 'PENDING_APPROVAL' ? { approvedAt: now, approvedById: cmd.actorId } : {}),
      });
      if (cmd.from === 'REVIEW') await this.writeReasons(tx, inv.id, cmd.reasons);

      // Passo 11 — um movimento de ajuste por linha com diferença, aplicado ao stock atual
      // (os movimentos ocorridos depois do snapshot ficam assim considerados). Entradas primeiro.
      const adjustments = inv.lines.flatMap((l) => {
        if (l.systemQty === null || l.countedQty === null) return [];
        const adj = adjustmentOf({ systemQty: l.systemQty, countedQty: l.countedQty });
        return adj ? [{ line: l, ...adj }] : [];
      });
      adjustments.sort((a, b) => (a.direction === b.direction ? a.line.lineNo - b.line.lineNo : a.direction === 'IN' ? -1 : 1));
      const movements: MovementInput[] = adjustments.map(({ line, direction, quantity }) => ({
        organizationId: inv.organizationId,
        stockPointId: inv.stockPointId,
        productId: line.productId,
        type: 'INVENTORY_ADJUSTMENT',
        direction,
        quantity,
        unitCost: line.unitCost ?? 0,
        documentType: DOC,
        documentId: inv.id,
        documentNumber: inv.number ?? '',
        userId: cmd.actorId,
        lot: line.lotNumber && line.expiryDate ? { lotNumber: line.lotNumber, expiryDate: line.expiryDate } : null,
        notes: cmd.reasons.get(line.id) ?? line.reason ?? null,
      }));
      await StockLedger.move(tx, movements);

      await tx.inventoryLine.updateMany({ where: { inventoryId: inv.id }, data: { adjustedQty: 0 } });
      if (adjustments.length) {
        const ids = adjustments.map((a) => a.line.id);
        const qtys = adjustments.map((a) => (a.direction === 'IN' ? a.quantity : -a.quantity));
        await tx.$executeRaw`
          UPDATE inventory_lines AS l SET "adjustedQty" = v.q
          FROM unnest(${ids}::uuid[], ${qtys}::numeric[]) AS v(id, q)
          WHERE l.id = v.id AND l."inventoryId" = ${inv.id}::uuid`;
      }
      // UC-S08 2.2 — inventário cíclico: data da última contagem dos pares contados.
      const counted = [...new Set(inv.lines.filter((l) => l.countedById).map((l) => l.productId))];
      if (counted.length) {
        await tx.stockBalance.updateMany({
          where: { organizationId: inv.organizationId, stockPointId: inv.stockPointId, productId: { in: counted } },
          data: { lastCountedAt: now },
        });
      }
      if (cmd.from === 'PENDING_APPROVAL') {
        await recordEvent(tx, { organizationId: inv.organizationId, documentType: DOC, documentId: inv.id, action: 'APPROVED', userId: cmd.actorId });
      }
      await recordEvent(tx, {
        organizationId: inv.organizationId,
        documentType: DOC,
        documentId: inv.id,
        action: 'REGULARIZED',
        userId: cmd.actorId,
        data: { movements: movements.length, differenceValue: cmd.differenceValue },
      });
      return { movements: movements.length };
    }, LONG_TX);
  }

  async cancel(inv: InventoryState, actorId: string, reason: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await transition(tx, inv, inv.status, { status: 'CANCELLED', cancelledAt: new Date(), cancelledById: actorId, cancellationReason: reason });
      await recordEvent(tx, { organizationId: inv.organizationId, documentType: DOC, documentId: inv.id, action: 'CANCELLED', userId: actorId, comment: reason });
    });
  }
}
