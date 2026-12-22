import { Prisma } from '@prisma/client';
import type { ReportFilters, ReportRunContext, ReportScope } from '../domain/report-definition';
import { daysBetween, endOfDay, periodRange, todayIn } from '../domain/report-time';

/**
 * Utilitários comuns às definições de relatórios (SQL parametrizado, períodos no fuso da
 * aplicação, etiquetas). Nunca concatenar valores do utilizador: usar sempre Prisma.sql.
 */

/** Número (Decimal/bigint/string → number); null/undefined → 0 */
export function num(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

export function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

export function round(value: number, decimals = 2): number {
  const f = 10 ** decimals;
  return Math.round(value * f) / f;
}

/** Pontos do âmbito como parâmetro uuid[] */
export function pointIds(scope: ReportScope): Prisma.Sql {
  return Prisma.sql`${scope.stockPointIds}::uuid[]`;
}

/** Condições de categoria/produto sobre a tabela de produtos com o alias indicado (sempre "AND …" ou vazio). */
export function productConditions(filters: ReportFilters, alias = 'p'): Prisma.Sql {
  const a = Prisma.raw(`"${alias.replace(/"/g, '')}"`);
  const parts: Prisma.Sql[] = [];
  if (filters.categoryIds?.length) parts.push(Prisma.sql`AND ${a}."categoryId" = ANY(${filters.categoryIds}::uuid[])`);
  if (filters.productIds?.length) parts.push(Prisma.sql`AND ${a}.id = ANY(${filters.productIds}::uuid[])`);
  return parts.length ? Prisma.join(parts, ' ') : Prisma.empty;
}

export function scopeToday(scope: ReportScope): string {
  return scope.today ?? todayIn(scope.timeZone);
}

/** Período do relatório (from/to já resolvidos pelo serviço) como instantes [start, end[. */
export function reportPeriod(ctx: ReportRunContext): { from: string; to: string; start: Date; end: Date; days: number } {
  const today = scopeToday(ctx.scope);
  const to = ctx.filters.to ?? today;
  const from = ctx.filters.from ?? to;
  const { start, end } = periodRange(from, to, ctx.scope.timeZone);
  return { from, to, start, end, days: daysBetween(from, to) + 1 };
}

/** Fim exclusivo do dia da data do relatório (por omissão hoje). */
export function reportCutoff(ctx: ReportRunContext): { date: string; cutoff: Date; isToday: boolean } {
  const today = scopeToday(ctx.scope);
  const date = ctx.filters.date ?? today;
  return { date, cutoff: endOfDay(date, ctx.scope.timeZone), isToday: date === today };
}

/** Coluna timestamp (UTC, sem fuso) convertida para a hora local do fuso */
export function localTime(column: Prisma.Sql, timeZone: string): Prisma.Sql {
  return Prisma.sql`((${column}) AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone}`;
}

/** Quantidade com sinal (+ entrada, − saída) de um movimento com o alias indicado */
export function signedQty(alias = 'm'): Prisma.Sql {
  const a = Prisma.raw(`"${alias.replace(/"/g, '')}"`);
  return Prisma.sql`CASE WHEN ${a}.direction = 'IN' THEN ${a}.quantity ELSE -${a}.quantity END`;
}

/**
 * Custo unitário em vigor numa data (fim exclusivo `cutoff`), a partir do histórico de custos:
 * novo custo da última alteração antes da data; senão o custo anterior à primeira alteração
 * depois da data; senão o custo atual do produto.
 */
export function costAt(cutoff: Date, productAlias = 'p'): Prisma.Sql {
  const p = Prisma.raw(`"${productAlias.replace(/"/g, '')}"`);
  return Prisma.sql`COALESCE(
    (SELECT h."newCost" FROM product_cost_history h WHERE h."productId" = ${p}.id AND h."changedAt" < ${cutoff} ORDER BY h."changedAt" DESC LIMIT 1),
    (SELECT h."oldCost" FROM product_cost_history h WHERE h."productId" = ${p}.id AND h."changedAt" >= ${cutoff} ORDER BY h."changedAt" ASC LIMIT 1),
    ${p}."costPrice")`;
}

export const MOVEMENT_TYPE_LABELS: Record<string, string> = {
  INITIAL_STOCK: 'Stock Inicial',
  SUPPLIER_RECEIPT: 'Receção de Fornecedor',
  TRANSFER_SHIPMENT: 'Expedição de Remessa',
  TRANSFER_RECEIPT: 'Receção de Remessa',
  TRANSFER_DISCREPANCY: 'Divergência de Remessa',
  INVENTORY_ADJUSTMENT: 'Ajuste de Inventário',
  ADJUSTMENT: 'Ajuste / Quebra',
  SUPPLIER_RETURN: 'Devolução a Fornecedor',
  SALE: 'Venda',
  SALE_CANCELLATION: 'Anulação de Venda',
  RETURN_RECEIPT: 'Devolução Recebida',
  REVERSAL: 'Estorno',
};

export const ADJUSTMENT_REASON_LABELS: Record<string, string> = {
  BREAKAGE: 'Quebra / Dano',
  THEFT: 'Furto / Roubo',
  EXPIRED: 'Produto expirado',
  INTERNAL_CONSUMPTION: 'Consumo interno',
  GIFT_SAMPLE: 'Oferta / Amostra',
  ERROR_CORRECTION: 'Correção de erro',
  OTHER: 'Outro',
};

const DOCUMENT_ROUTES: Record<string, string> = {
  TRANSFER: '/remessas',
  SUPPLIER_RECEIPT: '/rececao',
  INVENTORY: '/inventario',
  ADJUSTMENT: '/ajustes',
  SUPPLIER_RETURN: '/devolucoes',
  SALE: '/vendas',
};

/** Ligação para o documento de origem de um movimento (mesma regra do UC-S10 no ecrã). */
export function documentHref(documentType: string, documentId: string | null, documentNumber: string | null): string | null {
  const base = DOCUMENT_ROUTES[documentType];
  if (!base || !documentId) return null;
  if (documentType === 'ADJUSTMENT' && !documentNumber?.startsWith('AJS-')) return null;
  return `${base}/${documentId}`;
}

/** Percentagem de `part` em `total` (0 quando total = 0) */
export function share(part: number, total: number): number {
  return total ? round((part / total) * 100, 2) : 0;
}
