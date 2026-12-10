import { InvalidDataError } from '@/shared/domain/errors/domain.error';
import type { ReportDefinition, ReportResult } from '../../domain/report-definition';
import { formatDayPt } from '../../domain/report-time';
import { documentHref, MOVEMENT_TYPE_LABELS, num, reportPeriod, round } from '../report-sql';

export interface KardexMovement {
  direction: 'IN' | 'OUT';
  quantity: number;
  balanceAfter: number;
}

/**
 * Resumo do Kardex (UC-S10 4): saldo inicial = saldo após o último movimento anterior ao
 * período; saldo final = saldo inicial + entradas − saídas do período (igual ao saldo após o
 * último movimento do período, num registo consistente).
 */
export function kardexSummary(opening: number, movements: KardexMovement[]) {
  const totalIn = movements.filter((m) => m.direction === 'IN').reduce((s, m) => s + m.quantity, 0);
  const totalOut = movements.filter((m) => m.direction === 'OUT').reduce((s, m) => s + m.quantity, 0);
  return {
    openingBalance: round(opening, 3),
    totalIn: round(totalIn, 3),
    totalOut: round(totalOut, 3),
    closingBalance: round(movements.length ? movements[movements.length - 1].balanceAfter : opening, 3),
  };
}

/** Kardex por Produto (UC-S12 → UC-S10): movimentos de um produto num ponto, com saldos. */
export const movementsKardexReport: ReportDefinition = {
  key: 'movements-kardex',
  theme: 'MOVEMENTS',
  title: 'Kardex por Produto',
  description:
    'Ficha de movimentos de um produto num ponto de stock (UC-S10): saldo inicial, entradas, saídas, saldo após cada movimento e saldo final do período.',
  filters: { period: 'required', defaultPeriodDays: 30, singleProduct: true, singleStockPoint: true },
  async run(ctx): Promise<ReportResult> {
    const { prisma, scope, filters, limit } = ctx;
    const productId = filters.productIds?.[0];
    const stockPointId = scope.stockPointIds.length === 1 ? scope.stockPointIds[0] : undefined;
    if (!productId || !stockPointId) throw new InvalidDataError('Escolha um produto e um único ponto de stock', 'INVALID_REPORT_FILTERS');
    const { from, to, start, end } = reportPeriod(ctx);

    const [product, point, before, movements, current] = await Promise.all([
      prisma.product.findFirst({
        where: { id: productId, organizationId: scope.organizationId },
        select: { sku: true, name: true, unitOfMeasure: { select: { code: true } } },
      }),
      prisma.stockPoint.findUnique({ where: { id: stockPointId }, select: { name: true, businessUnit: { select: { name: true } } } }),
      prisma.stockMovement.findFirst({
        where: { stockPointId, productId, createdAt: { lt: start } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { balanceAfter: true },
      }),
      prisma.stockMovement.findMany({
        where: { organizationId: scope.organizationId, stockPointId, productId, createdAt: { gte: start, lt: end } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      prisma.stockBalance.findUnique({ where: { stockPointId_productId: { stockPointId, productId } }, select: { quantity: true } }),
    ]);
    if (!product) throw new InvalidDataError('Produto não encontrado', 'INVALID_REPORT_FILTERS');

    const users = await prisma.user.findMany({
      where: { id: { in: [...new Set(movements.map((m) => m.userId))] } },
      select: { id: true, name: true },
    });
    const userName = new Map(users.map((u) => [u.id, u.name]));
    const ledger = movements.map((m) => ({ direction: m.direction, quantity: num(m.quantity), balanceAfter: num(m.balanceAfter) }));
    const summary = kardexSummary(num(before?.balanceAfter), ledger);
    const valueIn = movements.filter((m) => m.direction === 'IN').reduce((s, m) => s + num(m.quantity) * num(m.unitCost), 0);
    const valueOut = movements.filter((m) => m.direction === 'OUT').reduce((s, m) => s + num(m.quantity) * num(m.unitCost), 0);

    const rows = movements.slice(0, limit).map((m) => {
      const quantity = num(m.quantity);
      return {
        createdAt: m.createdAt,
        type: m.type,
        typeLabel: MOVEMENT_TYPE_LABELS[m.type] ?? m.type,
        documentNumber: m.documentNumber,
        documentHref: documentHref(m.documentType, m.documentId, m.documentNumber),
        lotNumber: m.lotNumber,
        quantityIn: m.direction === 'IN' ? quantity : null,
        quantityOut: m.direction === 'OUT' ? quantity : null,
        balanceAfter: num(m.balanceAfter),
        unitCost: num(m.unitCost),
        value: round(quantity * num(m.unitCost) * (m.direction === 'IN' ? 1 : -1)),
        userName: userName.get(m.userId) ?? null,
        notes: m.notes,
      };
    });
    const unit = product.unitOfMeasure.code;

    return {
      columns: [
        { key: 'createdAt', label: 'Data/hora', type: 'datetime', width: 1.4 },
        { key: 'typeLabel', label: 'Tipo', width: 1.6 },
        { key: 'documentNumber', label: 'Documento', width: 1.3, link: '{documentHref}' },
        { key: 'lotNumber', label: 'Lote', width: 1 },
        { key: 'quantityIn', label: 'Entrada', type: 'number', total: 'sum' },
        { key: 'quantityOut', label: 'Saída', type: 'number', total: 'sum' },
        { key: 'balanceAfter', label: 'Saldo', type: 'number' },
        { key: 'unitCost', label: 'Custo unitário', type: 'money' },
        { key: 'value', label: 'Valor', type: 'money', total: 'sum' },
        { key: 'userName', label: 'Utilizador', width: 1.4 },
        { key: 'notes', label: 'Observações', width: 2 },
      ],
      rows,
      totals: { quantityIn: summary.totalIn, quantityOut: summary.totalOut, value: round(valueIn - valueOut) },
      kpis: [
        { label: `Saldo inicial (${unit})`, value: summary.openingBalance, type: 'number' },
        { label: 'Entradas', value: summary.totalIn, type: 'number' },
        { label: 'Saídas', value: summary.totalOut, type: 'number' },
        { label: `Saldo final (${unit})`, value: summary.closingBalance, type: 'number' },
        { label: 'Saldo atual', value: round(num(current?.quantity), 3), type: 'number' },
      ],
      chart: rows.length > 1 ? { type: 'line', x: 'createdAt', series: [{ key: 'balanceAfter', label: 'Saldo' }] } : undefined,
      notes: [
        `${product.name} (${product.sku}) · ${point?.name ?? ''}${point ? ` · ${point.businessUnit.name}` : ''} · ${formatDayPt(from)} a ${formatDayPt(to)}.`,
        'Saldo inicial = saldo após o último movimento anterior ao período; saldo final = saldo após o último movimento do período. Valor: + entradas, − saídas.',
      ],
    };
  },
};
