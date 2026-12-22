import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { allocateFefo } from '@/modules/transfers/domain/transfer-stock-rules';
import { DomainError, InvalidDataError } from '@/shared/domain/errors/domain.error';
import { InsufficientStockError, StockShortfall } from '@/shared/domain/errors/stock.errors';
import { PrismaService } from '@/shared/infrastructure/database/prisma.service';
import { MovementInput, StockLedger, nextDocumentNumber, recordEvent, round } from '@/shared/infrastructure/stock/stock-ledger';
import { SaleStatus } from '../domain/sale-policy';
import {
  CreateSaleCommand,
  ISaleRepository,
  SaleDetailData,
  SaleKpis,
  SaleListFilter,
  SaleListRow,
  SalePoint,
  SaleProduct,
  SaleState,
} from '../domain/sale-repository.interface';

const DOC = 'SALE' as const;
const num = (d: Prisma.Decimal | number | null | undefined) => (d === null || d === undefined ? 0 : Number(d));
const optNum = (d: Prisma.Decimal | null | undefined) => (d === null || d === undefined ? null : Number(d));

/** A venda mudou de estado entretanto (outro utilizador atuou primeiro). */
class SaleChangedError extends DomainError {
  constructor() {
    super('A venda foi alterada por outro utilizador. Atualize a página e tente novamente.', 'SALE_CHANGED', 409);
  }
}

const POINT_SELECT = {
  id: true,
  code: true,
  name: true,
  status: true,
  sellable: true,
  address: true,
  phone: true,
  businessUnit: { select: { id: true, code: true, name: true, nif: true, address: true, saleTaxRate: true, salePricesIncludeTax: true } },
} satisfies Prisma.StockPointSelect;

function toPoint(p: Prisma.StockPointGetPayload<{ select: typeof POINT_SELECT }>): SalePoint {
  return {
    id: p.id,
    code: p.code,
    name: p.name,
    active: p.status === 'ACTIVE',
    sellable: p.sellable,
    address: p.address,
    phone: p.phone,
    businessUnitId: p.businessUnit.id,
    businessUnitCode: p.businessUnit.code,
    businessUnitName: p.businessUnit.name,
    businessUnitNif: p.businessUnit.nif,
    businessUnitAddress: p.businessUnit.address,
    taxRate: num(p.businessUnit.saleTaxRate),
    pricesIncludeTax: p.businessUnit.salePricesIncludeTax,
  };
}

function toState(s: { id: string; organizationId: string; stockPointId: string; number: string; status: SaleStatus; total: Prisma.Decimal; fiscalDocumentNumber: string | null }): SaleState {
  return {
    id: s.id,
    organizationId: s.organizationId,
    stockPointId: s.stockPointId,
    number: s.number,
    status: s.status,
    total: num(s.total),
    fiscalDocumentNumber: s.fiscalDocumentNumber,
  };
}

@Injectable()
export class SalePrismaRepository implements ISaleRepository {
  constructor(private readonly prisma: PrismaService) {}

  async points(organizationId: string, ids: string[]): Promise<SalePoint[]> {
    if (!ids.length) return [];
    const rows = await this.prisma.stockPoint.findMany({
      where: { organizationId, id: { in: ids } },
      orderBy: [{ businessUnit: { code: 'asc' } }, { code: 'asc' }],
      select: POINT_SELECT,
    });
    return rows.map(toPoint);
  }

  async products(input: { organizationId: string; stockPointId: string; search?: string; productIds?: string[] }): Promise<SaleProduct[]> {
    const where: Prisma.ProductWhereInput = { organizationId: input.organizationId };
    if (input.productIds?.length) {
      where.id = { in: input.productIds };
    } else if (input.search) {
      const s = input.search.trim();
      where.status = 'ACTIVE';
      where.OR = [{ name: { contains: s, mode: 'insensitive' } }, { sku: { contains: s, mode: 'insensitive' } }, { barcodes: { some: { code: s } } }];
    } else {
      return [];
    }
    const products = await this.prisma.product.findMany({
      where,
      take: input.productIds?.length ? 200 : 20,
      orderBy: { name: 'asc' },
      select: {
        id: true,
        sku: true,
        name: true,
        status: true,
        tracksExpiry: true,
        salePrice: true,
        costPrice: true,
        vatRate: true,
        unitOfMeasure: { select: { code: true } },
        barcodes: { select: { code: true } },
      },
    });
    const available = await this.available(this.prisma, input.stockPointId, products.map((p) => p.id));
    return products.map((p) => ({
      id: p.id,
      sku: p.sku,
      name: p.name,
      unitCode: p.unitOfMeasure.code,
      active: p.status === 'ACTIVE',
      tracksExpiry: p.tracksExpiry,
      salePrice: optNum(p.salePrice),
      costPrice: num(p.costPrice),
      vatRate: optNum(p.vatRate),
      barcodes: p.barcodes.map((b) => b.code),
      available: available.get(p.id) ?? 0,
    }));
  }

  /** Disponível para venda: físico − reservado − quantidade em lotes expirados. */
  private async available(db: Prisma.TransactionClient, stockPointId: string, productIds: string[]): Promise<Map<string, number>> {
    if (!productIds.length) return new Map();
    const rows = await db.$queryRaw<{ productId: string; available: number }[]>`
      SELECT b."productId",
             (b.quantity - b.reserved - COALESCE((
               SELECT SUM(l.quantity) FROM stock_lots l
               WHERE l."stockPointId" = b."stockPointId" AND l."productId" = b."productId"
                 AND l.quantity > 0 AND l."expiryDate" < CURRENT_DATE), 0))::float8 AS available
      FROM stock_balances b
      WHERE b."stockPointId" = ${stockPointId}::uuid AND b."productId" = ANY(${productIds}::uuid[])`;
    return new Map(rows.map((r) => [r.productId, Math.max(round(r.available), 0)]));
  }

  async find(organizationId: string, id: string): Promise<SaleState | null> {
    const s = await this.prisma.sale.findFirst({ where: { id, organizationId } });
    return s ? toState(s) : null;
  }

  async detail(organizationId: string, id: string): Promise<SaleDetailData | null> {
    const s = await this.prisma.sale.findFirst({
      where: { id, organizationId },
      include: {
        stockPoint: { select: POINT_SELECT },
        lines: { orderBy: { lineNo: 'asc' }, include: { product: { select: { id: true, sku: true, name: true, unitOfMeasure: { select: { code: true } } } } } },
      },
    });
    if (!s) return null;
    const [users, movements] = await Promise.all([
      this.prisma.user.findMany({ where: { id: { in: [s.createdById, s.cancelledById].filter((x): x is string => !!x) } }, select: { id: true, name: true } }),
      this.prisma.stockMovement.findMany({
        where: { organizationId, documentId: s.id, type: 'SALE', lotNumber: { not: null } },
        select: { productId: true, lotNumber: true, quantity: true },
      }),
    ]);
    const user = (uid: string | null) => users.find((u) => u.id === uid) ?? null;
    return {
      sale: {
        ...toState(s),
        customerName: s.customerName,
        customerNif: s.customerNif,
        customerPhone: s.customerPhone,
        paymentMethod: s.paymentMethod,
        pricesIncludeTax: s.pricesIncludeTax,
        netTotal: num(s.netTotal),
        discountTotal: num(s.discountTotal),
        taxTotal: num(s.taxTotal),
        costTotal: num(s.costTotal),
        notes: s.notes,
        createdAt: s.createdAt,
        cancelledAt: s.cancelledAt,
        cancellationReason: s.cancellationReason,
        users: { createdBy: user(s.createdById), cancelledBy: user(s.cancelledById) },
        lines: s.lines.map((l) => ({
          id: l.id,
          lineNo: l.lineNo,
          product: { id: l.product.id, sku: l.product.sku, name: l.product.name, unitCode: l.product.unitOfMeasure.code },
          quantity: num(l.quantity),
          unitPrice: num(l.unitPrice),
          discountPct: num(l.discountPct),
          taxRate: num(l.taxRate),
          discount: num(l.discount),
          netAmount: num(l.netAmount),
          taxAmount: num(l.taxAmount),
          total: num(l.total),
          unitCost: num(l.unitCost),
          lots: movements.filter((m) => m.productId === l.productId).map((m) => ({ lotNumber: m.lotNumber!, quantity: num(m.quantity) })),
        })),
      },
      point: toPoint(s.stockPoint),
    };
  }

  private where(f: SaleListFilter): Prisma.SaleWhereInput {
    const where: Prisma.SaleWhereInput = { organizationId: f.organizationId, stockPointId: { in: f.scopeIds } };
    if (f.status) where.status = f.status;
    if (f.paymentMethod) where.paymentMethod = f.paymentMethod;
    if (f.from || f.to) where.createdAt = { ...(f.from ? { gte: f.from } : {}), ...(f.to ? { lte: f.to } : {}) };
    if (f.search) {
      const s = f.search;
      where.OR = [
        { number: { contains: s, mode: 'insensitive' } },
        { customerName: { contains: s, mode: 'insensitive' } },
        { customerNif: { contains: s, mode: 'insensitive' } },
        { fiscalDocumentNumber: { contains: s, mode: 'insensitive' } },
      ];
    }
    return where;
  }

  async list(f: SaleListFilter): Promise<{ items: SaleListRow[]; total: number }> {
    if (!f.scopeIds.length) return { items: [], total: 0 };
    const where = this.where(f);
    const [rows, total] = await Promise.all([
      this.prisma.sale.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (f.page - 1) * f.pageSize,
        take: f.pageSize,
        include: { stockPoint: { select: { id: true, code: true, name: true } }, _count: { select: { lines: true } } },
      }),
      this.prisma.sale.count({ where }),
    ]);
    const users = await this.prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.createdById))] } }, select: { id: true, name: true } });
    return {
      total,
      items: rows.map((r) => ({
        id: r.id,
        number: r.number,
        status: r.status,
        createdAt: r.createdAt,
        stockPoint: r.stockPoint,
        customerName: r.customerName,
        customerNif: r.customerNif,
        paymentMethod: r.paymentMethod,
        lineCount: r._count.lines,
        taxTotal: num(r.taxTotal),
        total: num(r.total),
        fiscalDocumentNumber: r.fiscalDocumentNumber,
        createdBy: users.find((u) => u.id === r.createdById) ?? { id: r.createdById, name: '—' },
      })),
    };
  }

  async kpis(organizationId: string, scopeIds: string[], dayStart: Date, monthStart: Date): Promise<SaleKpis> {
    const base = { organizationId, stockPointId: { in: scopeIds } };
    const [today, month, cancelled] = await Promise.all([
      this.prisma.sale.aggregate({ where: { ...base, status: 'ISSUED', createdAt: { gte: dayStart } }, _count: true, _sum: { total: true } }),
      this.prisma.sale.aggregate({ where: { ...base, status: 'ISSUED', createdAt: { gte: monthStart } }, _count: true, _sum: { total: true, taxTotal: true } }),
      this.prisma.sale.count({ where: { ...base, status: 'CANCELLED', cancelledAt: { gte: monthStart } } }),
    ]);
    return {
      today: { count: today._count, total: num(today._sum.total) },
      month: { count: month._count, total: num(month._sum.total), tax: num(month._sum.taxTotal) },
      cancelledThisMonth: cancelled,
    };
  }

  async create(cmd: CreateSaleCommand): Promise<{ id: string; number: string }> {
    const { point } = cmd;
    return this.prisma.$transaction(
      async (tx) => {
        const productIds = [...new Set(cmd.lines.map((l) => l.productId))];
        // Bloqueia os saldos e revalida o disponível dentro da transação.
        await StockLedger.lock(
          tx,
          cmd.organizationId,
          productIds.map((productId) => ({ stockPointId: point.id, productId })),
        );
        const available = await this.available(tx, point.id, productIds);
        const lots = await tx.stockLot.findMany({ where: { stockPointId: point.id, productId: { in: productIds }, quantity: { gt: 0 } } });
        const shortfalls: StockShortfall[] = [];
        const allocations = new Map<string, { lotNumber: string; expiryDate: Date; quantity: number }[]>();
        for (const l of cmd.lines) {
          const free = available.get(l.productId) ?? 0;
          if (l.quantity > free + 1e-9) {
            shortfalls.push({ stockPointId: point.id, productId: l.productId, requested: l.quantity, available: free });
            continue;
          }
          if (l.tracksExpiry) {
            const fefo = allocateFefo(
              lots.filter((x) => x.productId === l.productId).map((x) => ({ lotNumber: x.lotNumber, expiryDate: x.expiryDate, quantity: num(x.quantity) })),
              l.quantity,
            );
            if (fefo.shortfall > 1e-9) {
              shortfalls.push({ stockPointId: point.id, productId: l.productId, requested: l.quantity, available: round(l.quantity - fefo.shortfall) });
              continue;
            }
            allocations.set(l.productId, fefo.allocations);
          }
        }
        if (shortfalls.length) throw new InsufficientStockError(shortfalls, `Stock disponível insuficiente em ${shortfalls.length} produto(s). Reduza as quantidades.`);

        const number = await nextDocumentNumber(tx, {
          organizationId: cmd.organizationId,
          businessUnitId: point.businessUnitId,
          businessUnitCode: point.businessUnitCode,
          docType: 'VD',
        });
        const sale = await tx.sale.create({
          data: {
            organizationId: cmd.organizationId,
            businessUnitId: point.businessUnitId,
            stockPointId: point.id,
            number,
            customerName: cmd.customerName,
            customerNif: cmd.customerNif,
            customerPhone: cmd.customerPhone,
            paymentMethod: cmd.paymentMethod,
            pricesIncludeTax: cmd.pricesIncludeTax,
            netTotal: cmd.totals.netTotal,
            discountTotal: cmd.totals.discountTotal,
            taxTotal: cmd.totals.taxTotal,
            total: cmd.totals.total,
            costTotal: cmd.costTotal,
            notes: cmd.notes,
            createdById: cmd.actorId,
            lines: {
              create: cmd.lines.map((l, i) => ({
                lineNo: i + 1,
                productId: l.productId,
                quantity: l.quantity,
                unitPrice: l.unitPrice,
                discountPct: l.discountPct,
                taxRate: l.taxRate,
                discount: l.discount,
                netAmount: l.netAmount,
                taxAmount: l.taxAmount,
                total: l.total,
                unitCost: l.unitCost,
              })),
            },
          },
        });
        const movements: MovementInput[] = cmd.lines.flatMap((l) => {
          const base = {
            organizationId: cmd.organizationId,
            stockPointId: point.id,
            productId: l.productId,
            type: 'SALE' as const,
            direction: 'OUT' as const,
            unitCost: l.unitCost,
            documentType: DOC,
            documentId: sale.id,
            documentNumber: number,
            userId: cmd.actorId,
            notes: cmd.customerName,
          };
          const lotsOut = allocations.get(l.productId);
          if (!lotsOut) return [{ ...base, quantity: l.quantity }];
          return lotsOut.map((a) => ({ ...base, quantity: a.quantity, lot: { lotNumber: a.lotNumber, expiryDate: a.expiryDate } }));
        });
        await StockLedger.move(tx, movements);
        await recordEvent(tx, {
          organizationId: cmd.organizationId,
          documentType: DOC,
          documentId: sale.id,
          action: 'ISSUED',
          userId: cmd.actorId,
          data: { number, total: cmd.totals.total },
        });
        return { id: sale.id, number };
      },
      { timeout: 20_000 },
    );
  }

  async cancel(organizationId: string, id: string, actorId: string, reason: string): Promise<void> {
    await this.prisma.$transaction(
      async (tx) => {
        const sale = await tx.sale.findFirst({ where: { id, organizationId }, select: { number: true, stockPointId: true } });
        if (!sale) throw new SaleChangedError();
        const { count } = await tx.sale.updateMany({
          where: { id, organizationId, status: 'ISSUED' },
          data: { status: 'CANCELLED', cancelledById: actorId, cancelledAt: new Date(), cancellationReason: reason },
        });
        if (count !== 1) throw new SaleChangedError();
        const out = await tx.stockMovement.findMany({ where: { organizationId, documentId: id, type: 'SALE' }, orderBy: { createdAt: 'asc' } });
        const lotRows = await tx.stockLot.findMany({
          where: { stockPointId: sale.stockPointId, productId: { in: [...new Set(out.map((m) => m.productId))] } },
          select: { productId: true, lotNumber: true, expiryDate: true },
        });
        const movements: MovementInput[] = out.map((m) => {
          const lot = m.lotNumber ? lotRows.find((l) => l.productId === m.productId && l.lotNumber === m.lotNumber) : undefined;
          if (m.lotNumber && !lot) throw new InvalidDataError(`O lote ${m.lotNumber} já não existe no ponto de stock: não é possível anular a venda`);
          return {
            organizationId,
            stockPointId: m.stockPointId,
            productId: m.productId,
            type: 'SALE_CANCELLATION',
            direction: 'IN',
            quantity: num(m.quantity),
            unitCost: num(m.unitCost),
            documentType: DOC,
            documentId: id,
            documentNumber: sale.number,
            userId: actorId,
            lot: lot ? { lotNumber: lot.lotNumber, expiryDate: lot.expiryDate } : null,
            notes: `Anulação: ${reason}`,
          };
        });
        await StockLedger.move(tx, movements);
        await recordEvent(tx, { organizationId, documentType: DOC, documentId: id, action: 'CANCELLED', userId: actorId, comment: reason });
      },
      { timeout: 20_000 },
    );
  }

  async setFiscalDocument(organizationId: string, id: string, actorId: string, fiscalDocumentNumber: string | null): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.sale.updateMany({ where: { id, organizationId, status: 'ISSUED' }, data: { fiscalDocumentNumber } });
      if (count !== 1) throw new SaleChangedError();
      await recordEvent(tx, {
        organizationId,
        documentType: DOC,
        documentId: id,
        action: 'FISCAL_DOCUMENT_SET',
        userId: actorId,
        data: { fiscalDocumentNumber },
      });
    });
  }
}

