import { InvalidDataError } from '@/shared/domain/errors/domain.error';
import {
  REPORT_GROUP_BY_LABELS,
  type ReportColumn,
  type ReportDefinition,
  type ReportFilters,
  type ReportGroupBy,
  type ReportParam,
} from './report-definition';
import { addDays, daysBetween, isIsoDay } from './report-time';

/** Limites de linhas (UC-S12 RNF 1): ecrã e exportação. */
export const SCREEN_ROW_LIMIT = 10_000;
export const EXPORT_ROW_LIMIT = 50_000;
/** Período máximo aceite (evita consultas sem fim) */
export const MAX_PERIOD_DAYS = 3 * 366;
const MAX_IDS = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(message: string): never {
  throw new InvalidDataError(message, 'INVALID_REPORT_FILTERS');
}

function ids(value: unknown, label: string): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) fail(`${label}: lista inválida`);
  if (value.length > MAX_IDS) fail(`${label}: no máximo ${MAX_IDS} valores`);
  const out = [...new Set(value.map((v) => String(v)))];
  if (out.some((v) => !UUID.test(v))) fail(`${label}: identificador inválido`);
  return out.length ? out : undefined;
}

function day(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !isIsoDay(value)) fail(`${label}: data inválida (AAAA-MM-DD)`);
  return value;
}

function param(spec: ReportParam, raw: unknown): number | boolean | string {
  if (raw === undefined || raw === null || raw === '') return spec.default;
  switch (spec.type) {
    case 'boolean':
      if (raw === true || raw === 'true') return true;
      if (raw === false || raw === 'false') return false;
      return fail(`${spec.label}: valor inválido`);
    case 'select': {
      const value = String(raw);
      if (spec.options && !spec.options.some((o) => o.value === value)) fail(`${spec.label}: opção inválida`);
      return value;
    }
    default: {
      const n = typeof raw === 'number' ? raw : Number(raw);
      if (!Number.isFinite(n)) fail(`${spec.label}: indique um número`);
      if (spec.type === 'integer' && !Number.isInteger(n)) fail(`${spec.label}: indique um número inteiro`);
      if (spec.min !== undefined && n < spec.min) fail(`${spec.label}: mínimo ${spec.min}`);
      if (spec.max !== undefined && n > spec.max) fail(`${spec.label}: máximo ${spec.max}`);
      return n;
    }
  }
}

/**
 * Valida e normaliza os filtros pedidos de acordo com a especificação do relatório:
 * descarta filtros não aplicáveis, aplica o período por omissão (relativo a `today`), valida
 * datas, agrupamento e parâmetros (mínimo/máximo). Não resolve a visibilidade (ver ReportScope).
 */
export function normalizeFilters(def: Pick<ReportDefinition, 'filters'>, input: Record<string, unknown>, today: string): ReportFilters {
  const spec = def.filters;
  const out: ReportFilters = {
    businessUnitIds: ids(input.businessUnitIds, 'Unidades de Negócio'),
    stockPointIds: ids(input.stockPointIds, 'Pontos de stock'),
  };

  if (spec.period) {
    let from = day(input.from, 'Data inicial');
    let to = day(input.to, 'Data final');
    const rawDays = input.periodDays;
    if (!from && !to && rawDays !== undefined && rawDays !== null && rawDays !== '') {
      const n = Number(rawDays);
      if (!Number.isInteger(n) || n < 1 || n > MAX_PERIOD_DAYS) fail(`Período: indique entre 1 e ${MAX_PERIOD_DAYS} dias`);
      out.periodDays = n;
      to = today;
      from = addDays(today, -(n - 1));
    }
    // período por omissão: obrigatório, ou opcional com defaultPeriodDays (nunca todo o histórico por omissão)
    if (!from && !to && (spec.period === 'required' || spec.defaultPeriodDays)) {
      const n = spec.defaultPeriodDays ?? 30;
      to = today;
      from = addDays(today, -(n - 1));
    }
    if (from && !to) to = today;
    if (to && !from) from = addDays(to, -((spec.defaultPeriodDays ?? 30) - 1));
    if (from && to) {
      if (from > to) fail('A data inicial tem de ser anterior ou igual à data final');
      if (daysBetween(from, to) + 1 > MAX_PERIOD_DAYS) fail(`O período não pode exceder ${MAX_PERIOD_DAYS} dias`);
      out.from = from;
      out.to = to;
    }
  }

  if (spec.date) {
    const date = day(input.date, 'Data') ?? (spec.date === 'required' ? today : undefined);
    if (date && date > today) fail('A data não pode ser futura');
    if (date) out.date = date;
  }

  if (spec.categories) out.categoryIds = ids(input.categoryIds, 'Categorias');
  if (spec.products || spec.singleProduct) out.productIds = ids(input.productIds, 'Produtos');
  if (spec.singleProduct && out.productIds?.length !== 1) fail('Escolha um produto');
  if (spec.suppliers) out.supplierIds = ids(input.supplierIds, 'Fornecedores');

  if (spec.groupBy) {
    const raw = input.groupBy;
    if (raw === undefined || raw === null || raw === '') out.groupBy = spec.groupBy.default;
    else if (spec.groupBy.options.includes(raw as ReportGroupBy)) out.groupBy = raw as ReportGroupBy;
    else fail('Agrupamento inválido para este relatório');
  }

  if (spec.params?.length) {
    const raw = (input.params && typeof input.params === 'object' ? input.params : {}) as Record<string, unknown>;
    out.params = Object.fromEntries(spec.params.map((p) => [p.key, param(p, raw[p.key])]));
  }
  return out;
}

/** Totais por coluna (sum / avg / count) quando a definição não os calculou. */
export function computeTotals(columns: ReportColumn[], rows: Array<Record<string, unknown>>): Record<string, unknown> | undefined {
  const withTotals = columns.filter((c) => c.total);
  if (!withTotals.length) return undefined;
  const totals: Record<string, unknown> = {};
  for (const c of withTotals) {
    const values = rows
      .map((r) => r[c.key])
      .filter((v) => v !== null && v !== undefined && v !== '')
      .map((v) => (typeof v === 'number' ? v : Number(v)));
    if (c.total === 'count') {
      totals[c.key] = values.length;
      continue;
    }
    const numeric = values.filter((n) => Number.isFinite(n));
    const sum = numeric.reduce((s, n) => s + n, 0);
    const value = c.total === 'avg' ? (numeric.length ? sum / numeric.length : null) : sum;
    totals[c.key] = value === null ? null : Math.round(value * 10_000) / 10_000;
  }
  return totals;
}

export function groupByLabel(groupBy: ReportGroupBy | undefined): string | undefined {
  return groupBy ? REPORT_GROUP_BY_LABELS[groupBy] : undefined;
}

/** Converte filtros absolutos num período relativo (agendamentos: "últimos N dias"). */
export function toRelativeFilters(filters: ReportFilters): ReportFilters {
  const out: ReportFilters = { ...filters };
  if (out.from && out.to) out.periodDays = daysBetween(out.from, out.to) + 1;
  delete out.from;
  delete out.to;
  delete out.date;
  return out;
}
