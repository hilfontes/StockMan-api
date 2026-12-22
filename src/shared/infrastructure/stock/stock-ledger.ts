import { MovementDirection, MovementType, Prisma } from '@prisma/client';
import {
  InsufficientStockError,
  LotUnavailableError,
  StockLockedByInventoryError,
  StockShortfall,
} from '@/shared/domain/errors/stock.errors';
import { ReplenishmentAlerts } from './replenishment-alerts';

export type Tx = Prisma.TransactionClient;

export interface StockKey {
  stockPointId: string;
  productId: string;
}

export interface QuantityItem extends StockKey {
  quantity: number;
}

export interface MovementInput extends StockKey {
  organizationId: string;
  type: MovementType;
  direction: MovementDirection;
  quantity: number;
  unitCost: number;
  documentType: string;
  documentId: string;
  documentNumber: string;
  userId: string;
  /** Lote afetado (produtos com controlo de validade). Na entrada, cria/soma o lote. */
  lot?: { lotNumber: string; expiryDate: Date } | null;
  notes?: string | null;
}

interface LockedBalance {
  quantity: number;
  reserved: number;
}

const keyOf = (k: StockKey) => `${k.stockPointId}|${k.productId}`;

/**
 * Livro de stock: único ponto do sistema que altera saldos, reservas e lotes e escreve
 * movimentos (registo imutável — UC-S10). Todas as funções correm dentro de uma transação
 * do chamador; as linhas de saldo são bloqueadas (FOR UPDATE) por ordem determinística para
 * evitar que duas operações simultâneas consumam o mesmo stock (UC-T03 RNF 1).
 */
export const StockLedger = {
  async lock(tx: Tx, organizationId: string, keys: StockKey[]): Promise<Map<string, LockedBalance>> {
    const unique = [...new Map(keys.map((k) => [keyOf(k), k])).values()].sort((a, b) =>
      keyOf(a).localeCompare(keyOf(b)),
    );
    const result = new Map<string, LockedBalance>();
    for (const k of unique) {
      await tx.$executeRaw`
        INSERT INTO stock_balances (id, "organizationId", "stockPointId", "productId", quantity, reserved, "updatedAt")
        VALUES (gen_random_uuid(), ${organizationId}::uuid, ${k.stockPointId}::uuid, ${k.productId}::uuid, 0, 0, NOW())
        ON CONFLICT ("stockPointId", "productId") DO NOTHING`;
      const [row] = await tx.$queryRaw<{ quantity: number; reserved: number }[]>`
        SELECT quantity::float8 AS quantity, reserved::float8 AS reserved FROM stock_balances
        WHERE "stockPointId" = ${k.stockPointId}::uuid AND "productId" = ${k.productId}::uuid
        FOR UPDATE`;
      result.set(keyOf(k), { quantity: row?.quantity ?? 0, reserved: row?.reserved ?? 0 });
    }
    return result;
  },

  /**
   * Reserva quantidades (aprovação de remessa — regra 4.1). Falha se o disponível não chegar.
   * UC-S11 Validades 3 — os lotes expirados não contam como disponível para remessas.
   */
  async reserve(tx: Tx, organizationId: string, items: QuantityItem[]): Promise<void> {
    const totals = sumByKey(items);
    const balances = await StockLedger.lock(tx, organizationId, [...totals.values()]);
    const expired = await expiredQuantities(tx, [...totals.values()]);
    const shortfalls: StockShortfall[] = [];
    for (const item of totals.values()) {
      const b = balances.get(keyOf(item))!;
      const available = round(b.quantity - b.reserved - (expired.get(keyOf(item)) ?? 0));
      if (item.quantity > available + 1e-9) {
        shortfalls.push({ ...pick(item), requested: item.quantity, available: Math.max(available, 0) });
      }
    }
    if (shortfalls.length) throw new InsufficientStockError(shortfalls);
    for (const item of totals.values()) {
      await tx.stockBalance.update({
        where: { stockPointId_productId: pick(item) },
        data: { reserved: { increment: item.quantity } },
      });
    }
  },

  /** Liberta reservas (expedição, cancelamento, rejeição). Nunca deixa a reserva negativa. */
  async release(tx: Tx, organizationId: string, items: QuantityItem[]): Promise<void> {
    const totals = [...sumByKey(items).values()].filter((i) => i.quantity > 0);
    if (!totals.length) return;
    await StockLedger.lock(tx, organizationId, totals);
    for (const item of totals) {
      await tx.$executeRaw`
        UPDATE stock_balances SET reserved = GREATEST(reserved - ${item.quantity}::numeric, 0), "updatedAt" = NOW()
        WHERE "stockPointId" = ${item.stockPointId}::uuid AND "productId" = ${item.productId}::uuid`;
    }
  },

  /** Garante a existência das linhas de saldo (ex.: destino de uma remessa, para mostrar "A Receber"). */
  async ensureBalances(tx: Tx, organizationId: string, keys: StockKey[]): Promise<void> {
    await StockLedger.lock(tx, organizationId, keys);
  },

  /**
   * Aplica movimentos de entrada/saída, por ordem. Uma saída nunca deixa o stock físico
   * negativo nem consome lotes inexistentes. Devolve o saldo final por ponto/produto.
   */
  async move(tx: Tx, movements: MovementInput[]): Promise<void> {
    const valid = movements.filter((m) => m.quantity > 0);
    if (!valid.length) return;
    const organizationId = valid[0]!.organizationId;
    // UC-S08 4 — a regularização do próprio inventário é o único movimento permitido em produtos bloqueados.
    await StockLedger.assertNotLocked(tx, organizationId, valid.filter((m) => m.type !== 'INVENTORY_ADJUSTMENT'));
    const balances = await StockLedger.lock(tx, organizationId, valid);
    const shortfalls: StockShortfall[] = [];
    const start = Date.now();
    let seq = 0;

    for (const m of valid) {
      // 1 ms por movimento: preserva a ordem de aplicação no Kardex (saldo após cada movimento).
      const now = new Date(start + seq++);
      const b = balances.get(keyOf(m))!;
      const next = round(m.direction === 'IN' ? b.quantity + m.quantity : b.quantity - m.quantity);
      if (next < -1e-9) {
        shortfalls.push({ ...pick(m), requested: m.quantity, available: Math.max(b.quantity, 0) });
        continue;
      }
      b.quantity = next;
      if (m.lot) await applyLot(tx, m);
      await tx.stockBalance.update({
        where: { stockPointId_productId: pick(m) },
        data: { quantity: next, lastMovementAt: now },
      });
      await tx.stockMovement.create({
        data: {
          organizationId: m.organizationId,
          stockPointId: m.stockPointId,
          productId: m.productId,
          lotNumber: m.lot?.lotNumber ?? null,
          type: m.type,
          direction: m.direction,
          quantity: m.quantity,
          balanceAfter: next,
          unitCost: m.unitCost,
          documentType: m.documentType,
          documentId: m.documentId,
          documentNumber: m.documentNumber,
          userId: m.userId,
          notes: m.notes ?? null,
          createdAt: now,
        },
      });
    }
    if (shortfalls.length) {
      throw new InsufficientStockError(shortfalls, 'Stock físico insuficiente para registar a saída.');
    }
    const productIds = [...new Set(valid.map((m) => m.productId))];
    await tx.product.updateMany({ where: { id: { in: productIds }, hasMovements: false }, data: { hasMovements: true } });
    // UC-S11 1–2 / 7 — recalcula os alertas de reposição dos pares afetados.
    await ReplenishmentAlerts.sync(tx, organizationId, valid);
  },

  /**
   * UC-S08 4 — recusa movimentos em produtos incluídos num inventário aberto com
   * "Bloquear movimentos" (Em Contagem, Em Revisão ou a aguardar aprovação).
   */
  async assertNotLocked(tx: Tx, organizationId: string, keys: StockKey[]): Promise<void> {
    if (!keys.length) return;
    const unique = [...new Map(keys.map((k) => [keyOf(k), k])).values()];
    const locks = await tx.$queryRaw<{ stockPointId: string; productId: string; inventoryId: string; inventoryNumber: string | null }[]>`
      SELECT DISTINCT l."productId", i."stockPointId", i.id AS "inventoryId", i.number AS "inventoryNumber"
      FROM inventory_lines l JOIN inventories i ON i.id = l."inventoryId"
      WHERE i."organizationId" = ${organizationId}::uuid
        AND i."blockMovements" = TRUE
        AND i.status IN ('COUNTING', 'REVIEW', 'PENDING_APPROVAL')
        AND (i."stockPointId", l."productId") IN (
          SELECT * FROM unnest(${unique.map((k) => k.stockPointId)}::uuid[], ${unique.map((k) => k.productId)}::uuid[])
        )`;
    if (locks.length) throw new StockLockedByInventoryError(locks);
  },
};

/** Quantidade em lotes expirados (validade anterior a hoje) por ponto/produto. */
async function expiredQuantities(tx: Tx, keys: StockKey[]): Promise<Map<string, number>> {
  if (!keys.length) return new Map();
  const rows = await tx.$queryRaw<{ stockPointId: string; productId: string; quantity: number }[]>`
    SELECT "stockPointId", "productId", SUM(quantity)::float8 AS quantity
    FROM stock_lots
    WHERE quantity > 0 AND "expiryDate" < CURRENT_DATE
      AND ("stockPointId", "productId") IN (
        SELECT * FROM unnest(${keys.map((k) => k.stockPointId)}::uuid[], ${keys.map((k) => k.productId)}::uuid[]))
    GROUP BY 1, 2`;
  return new Map(rows.map((r) => [keyOf(r), r.quantity]));
}

async function applyLot(tx: Tx, m: MovementInput): Promise<void> {
  const lot = m.lot!;
  const where = {
    stockPointId_productId_lotNumber: { stockPointId: m.stockPointId, productId: m.productId, lotNumber: lot.lotNumber },
  };
  if (m.direction === 'IN') {
    await tx.stockLot.upsert({
      where,
      create: {
        organizationId: m.organizationId,
        stockPointId: m.stockPointId,
        productId: m.productId,
        lotNumber: lot.lotNumber,
        expiryDate: lot.expiryDate,
        quantity: m.quantity,
      },
      update: { quantity: { increment: m.quantity } },
    });
    return;
  }
  const existing = await tx.stockLot.findUnique({ where });
  if (!existing) throw new LotUnavailableError(lot.lotNumber, 'não existe no ponto de stock');
  if (Number(existing.quantity) + 1e-9 < m.quantity) {
    throw new LotUnavailableError(lot.lotNumber, `só tem ${Number(existing.quantity)} disponível`);
  }
  await tx.stockLot.update({ where, data: { quantity: { decrement: m.quantity } } });
}

function sumByKey(items: QuantityItem[]): Map<string, QuantityItem> {
  const totals = new Map<string, QuantityItem>();
  for (const i of items) {
    const k = keyOf(i);
    const t = totals.get(k);
    if (t) t.quantity = round(t.quantity + i.quantity);
    else totals.set(k, { ...pick(i), quantity: i.quantity });
  }
  return totals;
}

function pick(k: StockKey): StockKey {
  return { stockPointId: k.stockPointId, productId: k.productId };
}

export function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** Prefixos de numeração (00-visao-geral 7.4). */
export type DocumentPrefix = 'REM' | 'REC' | 'INV' | 'AJS' | 'REQ' | 'DEV' | 'VD';

/** Tipos de documento usados em movimentos (documentType) e na linha temporal (DocumentEvent). */
export type DocumentKind = 'TRANSFER' | 'SUPPLIER_RECEIPT' | 'INVENTORY' | 'ADJUSTMENT' | 'REQUISITION' | 'SUPPLIER_RETURN' | 'SALE';

/**
 * Numeração sequencial por UN e ano (UC-T02 7): <PREFIXO>-<UN>-<ANO>-<SEQ 6 dígitos>.
 * O UPSERT … RETURNING é atómico e bloqueia a linha da sequência até ao fim da transação.
 */
export async function nextDocumentNumber(
  tx: Tx,
  input: { organizationId: string; businessUnitId: string; businessUnitCode: string; docType: DocumentPrefix; date?: Date },
): Promise<string> {
  const year = (input.date ?? new Date()).getFullYear();
  const [row] = await tx.$queryRaw<{ lastValue: number }[]>`
    INSERT INTO document_sequences ("organizationId", "businessUnitId", "docType", year, "lastValue")
    VALUES (${input.organizationId}::uuid, ${input.businessUnitId}::uuid, ${input.docType}, ${year}, 1)
    ON CONFLICT ("organizationId", "businessUnitId", "docType", year)
    DO UPDATE SET "lastValue" = document_sequences."lastValue" + 1
    RETURNING "lastValue"`;
  return `${input.docType}-${input.businessUnitCode}-${year}-${String(row!.lastValue).padStart(6, '0')}`;
}

/** Evento da linha temporal de um documento (UC-T01 A1.3). */
export function recordEvent(
  tx: Tx,
  e: { organizationId: string; documentType: DocumentKind; documentId: string; action: string; userId: string | null; comment?: string | null; data?: unknown },
) {
  return tx.documentEvent.create({
    data: {
      organizationId: e.organizationId,
      documentType: e.documentType,
      documentId: e.documentId,
      action: e.action,
      userId: e.userId,
      comment: e.comment ?? null,
      data: e.data === undefined ? Prisma.JsonNull : (JSON.parse(JSON.stringify(e.data)) as Prisma.InputJsonValue),
    },
  });
}
