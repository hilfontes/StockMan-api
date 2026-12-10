import { Prisma } from '@prisma/client';
import type { ReportFilters, ReportRunContext } from '../../domain/report-definition';

/**
 * Funções auxiliares partilhadas pelas definições dos temas Remessas, Receções, Inventário e Gestão.
 * Puras (sem acesso à base de dados) exceto onde devolvem fragmentos SQL parametrizados.
 */

// ─── Conversões ───────────────────────────────────────────────────────────────

/** Decimal / BigInt / string / null → number (null → 0). */
export function num(v: unknown): number {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'bigint') return Number(v);
  const n = Number(typeof v === 'object' && 'toString' in (v as object) ? (v as { toString(): string }).toString() : v);
  return Number.isFinite(n) ? n : 0;
}

/** Como num(), mas mantém null. */
export function numOrNull(v: unknown): number | null {
  return v === null || v === undefined ? null : num(v);
}

export function round(v: number, decimals = 2): number {
  const f = 10 ** decimals;
  return Math.round((v + Number.EPSILON) * f) / f;
}

/** Percentagem a/b×100 (null quando b = 0). */
export function pct(part: number, whole: number, decimals = 1): number | null {
  if (!whole) return null;
  return round((part / whole) * 100, decimals);
}

// ─── Datas e fuso horário ────────────────────────────────────────────────────

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function wallClockUtcMs(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(instant));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
}

/** Instante UTC da meia-noite local de AAAA-MM-DD no fuso indicado (ex.: Africa/Luanda → 23:00Z do dia anterior). */
export function zonedStartOfDayUtc(date: string, timeZone: string): Date {
  if (!DATE_RE.test(date)) throw new Error(`Data inválida: ${date}`);
  const [y, m, d] = date.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d);
  let offset = wallClockUtcMs(guess, timeZone) - guess;
  let result = guess - offset;
  // Ajuste para mudanças de hora (o desvio no instante calculado pode diferir do desvio na estimativa)
  const offset2 = wallClockUtcMs(result, timeZone) - result;
  if (offset2 !== offset) {
    offset = offset2;
    result = guess - offset;
  }
  return new Date(result);
}

/** AAAA-MM-DD + n dias (aritmética de calendário, sem fuso). */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Data local (AAAA-MM-DD) de um instante no fuso indicado. */
export function localDate(instant: Date, timeZone: string): string {
  return new Date(wallClockUtcMs(instant.getTime(), timeZone)).toISOString().slice(0, 10);
}

/** Período [from, to] (datas locais inclusivas) → limites UTC [início, fim[ para colunas timestamp. */
export interface PeriodBounds {
  /** Início inclusivo (UTC) ou null sem limite */
  start: Date | null;
  /** Fim exclusivo (UTC, meia-noite local do dia seguinte a "to") ou null sem limite */
  end: Date | null;
}

export function periodBounds(filters: Pick<ReportFilters, 'from' | 'to'>, timeZone: string): PeriodBounds {
  return {
    start: filters.from ? zonedStartOfDayUtc(filters.from, timeZone) : null,
    end: filters.to ? zonedStartOfDayUtc(addDays(filters.to, 1), timeZone) : null,
  };
}

/**
 * As colunas DateTime do Prisma são `timestamp(3)` sem fuso com valores UTC. O limite é enviado como texto
 * UTC sem sufixo e convertido em `timestamp`, para não depender do fuso da sessão PostgreSQL.
 */
export function sqlTimestamp(d: Date): Prisma.Sql {
  return Prisma.sql`${d.toISOString().replace('Z', '')}::timestamp`;
}

/** Condição "coluna timestamp dentro do período" (TRUE sem período). */
export function sqlInPeriod(column: Prisma.Sql, bounds: PeriodBounds): Prisma.Sql {
  const conds: Prisma.Sql[] = [];
  if (bounds.start) conds.push(Prisma.sql`${column} >= ${sqlTimestamp(bounds.start)}`);
  if (bounds.end) conds.push(Prisma.sql`${column} < ${sqlTimestamp(bounds.end)}`);
  return conds.length ? Prisma.join(conds, ' AND ') : Prisma.sql`TRUE`;
}

/** Condição "coluna date dentro do período" (datas locais inclusivas). */
export function sqlDateInPeriod(column: Prisma.Sql, filters: Pick<ReportFilters, 'from' | 'to'>): Prisma.Sql {
  const conds: Prisma.Sql[] = [];
  if (filters.from) conds.push(Prisma.sql`${column} >= ${filters.from}::date`);
  if (filters.to) conds.push(Prisma.sql`${column} <= ${filters.to}::date`);
  return conds.length ? Prisma.join(conds, ' AND ') : Prisma.sql`TRUE`;
}

/** Mês local (AAAA-MM) de uma coluna timestamp UTC. */
export function sqlLocalMonth(column: Prisma.Sql, timeZone: string): Prisma.Sql {
  return Prisma.sql`to_char((${column} AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone}, 'YYYY-MM')`;
}

const MONTHS_PT = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

/** "2026-12" → "dez/2026" */
export function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return MONTHS_PT[m - 1] ? `${MONTHS_PT[m - 1]}/${y}` : month;
}

/** Meses (AAAA-MM) entre duas datas AAAA-MM-DD, inclusive. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.slice(0, 7).split('-').map(Number);
  const [ty, tm] = to.slice(0, 7).split('-').map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    if (out.length > 600) break;
  }
  return out;
}

/** Horas entre dois instantes (null se algum faltar; negativo → 0, p.ex. carimbos da mesma transação). */
export function hoursBetween(a: Date | null | undefined, b: Date | null | undefined): number | null {
  if (!a || !b) return null;
  const h = (b.getTime() - a.getTime()) / 3_600_000;
  return Math.max(0, h);
}

// ─── Âmbito e filtros de produto ─────────────────────────────────────────────

export function sqlUuidArray(ids: string[]): Prisma.Sql {
  return Prisma.sql`${ids}::uuid[]`;
}

/**
 * Condição de produto (categorias — incluindo as subcategorias diretas, como na lista de stock — e produtos)
 * sobre a coluna indicada com o id do produto. TRUE sem filtros.
 */
export function sqlProductFilter(productIdColumn: Prisma.Sql, filters: ReportFilters): Prisma.Sql {
  const conds: Prisma.Sql[] = [];
  if (filters.productIds?.length) conds.push(Prisma.sql`${productIdColumn} = ANY(${sqlUuidArray(filters.productIds)})`);
  if (filters.categoryIds?.length) {
    const ids = sqlUuidArray(filters.categoryIds);
    conds.push(Prisma.sql`${productIdColumn} IN (
      SELECT fp.id FROM products fp JOIN categories fc ON fc.id = fp."categoryId"
      WHERE fc.id = ANY(${ids}) OR fc."parentId" = ANY(${ids}))`);
  }
  return conds.length ? Prisma.join(conds, ' AND ') : Prisma.sql`TRUE`;
}

export function hasProductFilter(filters: ReportFilters): boolean {
  return !!(filters.productIds?.length || filters.categoryIds?.length);
}

/** Visibilidade de uma remessa: origem OU destino nos pontos do âmbito (como em UC-T01). */
export function sqlTransferVisible(alias: string, ctx: ReportRunContext): Prisma.Sql {
  const t = Prisma.raw(alias);
  const ids = sqlUuidArray(ctx.scope.stockPointIds);
  return Prisma.sql`${t}."organizationId" = ${ctx.scope.organizationId}::uuid
    AND (${t}."originStockPointId" = ANY(${ids}) OR ${t}."destinationStockPointId" = ANY(${ids}))`;
}

/** Parâmetro específico do relatório, com o valor por omissão quando ausente ou de outro tipo. */
export function param(filters: ReportFilters, key: string, fallback: string): string;
export function param(filters: ReportFilters, key: string, fallback: number): number;
export function param(filters: ReportFilters, key: string, fallback: boolean): boolean;
export function param(filters: ReportFilters, key: string, fallback: number | boolean | string): number | boolean | string {
  const v = filters.params?.[key];
  return v === undefined || v === null || typeof v !== typeof fallback ? fallback : v;
}

// ─── Rótulos (iguais aos do ecrã) ────────────────────────────────────────────

export const TRANSFER_STATUS_ORDER = [
  'DRAFT',
  'SUBMITTED',
  'AWAITING_DESTINATION',
  'APPROVED',
  'SHIPPED',
  'RECEIVED',
  'RECEIVED_WITH_DISCREPANCIES',
  'CLOSED',
  'REJECTED',
  'CANCELLED',
] as const;

export const TRANSFER_STATUS_LABEL: Record<string, string> = {
  DRAFT: 'Rascunho',
  SUBMITTED: 'Submetida',
  AWAITING_DESTINATION: 'Aguarda Destino',
  APPROVED: 'Aprovada',
  SHIPPED: 'Em Trânsito',
  RECEIVED: 'Recebida',
  RECEIVED_WITH_DISCREPANCIES: 'Com Divergências',
  CLOSED: 'Fechada',
  REJECTED: 'Rejeitada',
  CANCELLED: 'Cancelada',
};

export const TRANSFER_TYPE_LABEL: Record<string, string> = {
  INTERNAL: 'Interna',
  INTER_UNIT: 'Entre UN',
  REPLENISHMENT: 'Reposição',
  REQUISITION_FULFILMENT: 'Requisição',
  RETURN: 'Devolução',
};

export const DISCREPANCY_TYPE_LABEL: Record<string, string> = { SHORTAGE: 'Falta', SURPLUS: 'Sobra', DAMAGE: 'Dano' };

export const DISCREPANCY_STATUS_LABEL: Record<string, string> = {
  OPEN: 'Por tratar',
  DISPUTED: 'Em disputa',
  RESOLVED: 'Resolvida',
};

export const RESOLUTION_LABEL: Record<string, string> = {
  FOUND_AT_ORIGIN: 'Encontrado na origem',
  COMPLEMENTARY_SHIPMENT: 'Envio complementar',
  TRANSIT_LOSS: 'Perda em trânsito',
  ORIGIN_ERROR_CONFIRMED: 'Erro da origem confirmado',
  RETURN_TO_ORIGIN: 'Devolver à origem',
  ACCEPT_AS_ENTRY: 'Aceite como entrada',
  WRITE_OFF: 'Abatido (quebra)',
  ACCEPT_DAMAGED: 'Aceite danificado',
};

export const RESPONSIBLE_LABEL: Record<string, string> = { ORIGIN: 'Origem', CARRIER: 'Transportador', DESTINATION: 'Destino' };

export const INVENTORY_STATUS_LABEL: Record<string, string> = {
  DRAFT: 'Rascunho',
  COUNTING: 'Em Contagem',
  REVIEW: 'Em Revisão',
  PENDING_APPROVAL: 'Aguarda Aprovação',
  REGULARIZED: 'Regularizado',
  CANCELLED: 'Cancelado',
};

export const INVENTORY_TYPE_LABEL: Record<string, string> = {
  TOTAL: 'Total',
  CATEGORY: 'Por Categoria',
  LIST: 'Por Lista de Produtos',
  CYCLIC: 'Cíclico',
};
