import { normalizeSku } from '../../domain/product.entity';
import type { CreateProductDto, UpdateProductDto } from '../dtos/catalog.dtos';
import { IMPORT_COLUMNS, ImportField, normalizeKey } from './product-import.columns';
import type { ParsedRow, RawValue } from './product-import.parser';

/** Dados da Organização necessários para validar a importação (carregados uma vez). */
export interface ImportCategory {
  id: string;
  code: string | null;
  name: string;
  parentId: string | null;
  status: string;
}
export interface ImportUnit {
  id: string;
  code: string;
  name: string;
  status: string;
}
export interface ImportSupplier {
  id: string;
  code: string;
  nif: string;
  name: string;
  status: string;
}
export interface ExistingProduct {
  id: string;
  sku: string;
  name: string;
  categoryId: string;
  unitOfMeasureId: string;
  preferredSupplierId: string | null;
  description: string | null;
  brand: string | null;
  costPrice: number;
  salePrice: number | null;
  vatRate: number | null;
  tracksExpiry: boolean;
  expiryAlertDays: number;
  defaultMinStock: number;
  defaultMaxStock: number | null;
  barcodes: string[];
  packagings: Array<{ name: string; factor: number }>;
  hasMovements: boolean;
  status: string;
}
export interface ImportLookups {
  categories: ImportCategory[];
  units: ImportUnit[];
  suppliers: ImportSupplier[];
  /** Produtos da Organização por SKU normalizado */
  productsBySku: Map<string, ExistingProduct>;
  /** Código de barras → id do produto que o usa */
  barcodeOwners: Map<string, string>;
}

export type ImportAction = 'CREATE' | 'UPDATE' | 'UNCHANGED' | 'ERROR';

export interface ImportRowResult {
  row: number;
  action: ImportAction;
  sku: string | null;
  name: string | null;
  errors: string[];
  warnings: string[];
  /** Alterações de uma linha UPDATE (ex.: "Preço de Custo: 850 → 900") */
  changes: string[];
  /** Dados a gravar (CREATE / UPDATE) */
  create?: CreateProductDto;
  update?: { productId: string; dto: UpdateProductDto };
}

const LABEL = Object.fromEntries(IMPORT_COLUMNS.map((c) => [c.field, c.header])) as Record<ImportField, string>;

// ─── Conversão de valores ─────────────────────────────────────────────────────

function text(v: RawValue | undefined): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v).trim();
  return s === '' ? null : s;
}

/** Números em formato PT (1.250,50), EN (1,250.50) ou simples; null quando vazio; NaN quando inválido. */
export function parseNumber(v: RawValue | undefined): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : Number.NaN;
  if (typeof v === 'boolean' || v instanceof Date) return Number.NaN;
  let s = v.replace(/[\s ]/g, '').replace(/(kz|aoa|%)$/i, '');
  if (s === '') return null;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) {
    s = lastComma > lastDot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (lastComma >= 0) {
    s = /^-?\d{1,3}(,\d{3})+$/.test(s) && s.split(',').length > 2 ? s.replace(/,/g, '') : s.replace(',', '.');
  } else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) {
    s = s.replace(/\./g, ''); // 1.250 = mil duzentos e cinquenta (PT)
  }
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : Number.NaN;
}

export function parseBoolean(v: RawValue | undefined): boolean | null | 'invalid' {
  if (v === null || v === undefined) return null;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v === 1 ? true : v === 0 ? false : 'invalid';
  const k = normalizeKey(String(v));
  if (['sim', 's', 'yes', 'y', 'true', 'verdadeiro', '1', 'x'].includes(k)) return true;
  if (['nao', 'n', 'no', 'false', 'falso', '0'].includes(k)) return false;
  return 'invalid';
}

/**
 * Embalagens alternativas: "Caixa 12=12; Fardo=6" (também aceita ":" em vez de "=").
 * Devolve a lista ou a mensagem de erro.
 */
export function parsePackagings(value: string): Array<{ name: string; factor: number }> | string {
  const items = value.split(/[;\n|]+/).map((s) => s.trim()).filter(Boolean);
  if (items.length > 10) return 'Embalagens: máximo de 10 por produto';
  const result: Array<{ name: string; factor: number }> = [];
  for (const item of items) {
    const m = /^(.+?)\s*[=:]\s*([^=:]+)$/.exec(item);
    const name = m?.[1]?.trim() ?? '';
    const factor = m ? parseNumber(m[2]!.trim()) : null;
    if (!m || !name) return `Embalagens: "${item}" deve ter o formato Nome=quantidade (ex.: Caixa 12=12)`;
    if (name.length > 40) return `Embalagens: o nome "${name}" tem mais de 40 caracteres`;
    if (factor === null || Number.isNaN(factor) || factor < 0.001) return `Embalagens: a quantidade de "${name}" tem de ser um número maior que 0`;
    if (result.some((r) => normalizeKey(r.name) === normalizeKey(name))) return `Embalagens: "${name}" está repetida`;
    result.push({ name, factor: round(factor, 3) });
  }
  return result;
}

export function formatPackagings(list: Array<{ name: string; factor: number }>): string {
  return [...list]
    .sort((a, b) => a.name.localeCompare(b.name, 'pt'))
    .map((p) => `${p.name}=${new Intl.NumberFormat('pt-PT', { maximumFractionDigits: 3, useGrouping: false }).format(p.factor)}`)
    .join('; ');
}

function round(n: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
}

// ─── Resolução de referências ─────────────────────────────────────────────────

export class ReferenceResolver {
  private readonly categoryPaths: Array<{ category: ImportCategory; segments: string[] }>;

  constructor(private readonly lookups: ImportLookups) {
    const byId = new Map(lookups.categories.map((c) => [c.id, c]));
    this.categoryPaths = lookups.categories.map((category) => {
      const segments: string[] = [];
      let current: ImportCategory | undefined = category;
      const guard = new Set<string>();
      while (current && !guard.has(current.id)) {
        guard.add(current.id);
        segments.unshift(normalizeKey(current.name));
        current = current.parentId ? byId.get(current.parentId) : undefined;
      }
      return { category, segments };
    });
  }

  category(value: string): { id?: string; error?: string } {
    const code = value.trim().toUpperCase();
    const byCode = this.lookups.categories.find((c) => c.code && c.code.toUpperCase() === code);
    let matches = byCode ? [byCode] : [];
    if (!matches.length) {
      const wanted = value.split('>').map((s) => normalizeKey(s)).filter(Boolean);
      matches = this.categoryPaths
        .filter(({ segments }) => wanted.length <= segments.length && wanted.every((w, i) => segments[segments.length - wanted.length + i] === w))
        .map((p) => p.category);
    }
    if (!matches.length) return { error: `Categoria "${value}" não existe` };
    if (matches.length > 1) {
      return { error: `Há ${matches.length} categorias "${value}": indique o código ou o caminho "Pai > Filho"` };
    }
    const [c] = matches;
    if (c!.status !== 'ACTIVE') return { error: `A categoria "${value}" está inativa` };
    return { id: c!.id };
  }

  unit(value: string): { id?: string; error?: string } {
    const key = normalizeKey(value);
    const u =
      this.lookups.units.find((x) => x.code.toUpperCase() === value.trim().toUpperCase()) ??
      this.lookups.units.find((x) => normalizeKey(x.name) === key);
    if (!u) return { error: `Unidade de medida "${value}" não existe` };
    if (u.status !== 'ACTIVE') return { error: `A unidade de medida "${value}" está inativa` };
    return { id: u.id };
  }

  supplier(value: string): { id?: string; error?: string } {
    const key = normalizeKey(value);
    const digits = value.replace(/\s/g, '');
    let matches = this.lookups.suppliers.filter((s) => s.code.toUpperCase() === value.trim().toUpperCase() || s.nif === digits);
    if (!matches.length) matches = this.lookups.suppliers.filter((s) => normalizeKey(s.name) === key);
    if (!matches.length) return { error: `Fornecedor "${value}" não existe` };
    if (matches.length > 1) return { error: `Há vários fornecedores "${value}": indique o código ou o NIF` };
    if (matches[0]!.status !== 'ACTIVE') return { error: `O fornecedor "${value}" está inativo` };
    return { id: matches[0]!.id };
  }

  categoryName(id: string): string {
    return this.lookups.categories.find((c) => c.id === id)?.name ?? id;
  }
  unitName(id: string): string {
    return this.lookups.units.find((u) => u.id === id)?.code ?? id;
  }
  supplierName(id: string | null): string {
    if (!id) return '—';
    return this.lookups.suppliers.find((s) => s.id === id)?.name ?? id;
  }
}

// ─── Validação ────────────────────────────────────────────────────────────────

interface RowData {
  name?: string;
  sku?: string;
  barcodes?: string[];
  categoryId?: string;
  unitOfMeasureId?: string;
  costPrice?: number;
  salePrice?: number;
  tracksExpiry?: boolean;
  defaultMinStock?: number;
  defaultMaxStock?: number;
  vatRate?: number;
  expiryAlertDays?: number;
  brand?: string;
  description?: string;
  preferredSupplierId?: string;
  packagings?: Array<{ name: string; factor: number }>;
}

/** Lê e valida os valores de uma linha (formato e referências), independentemente de criar ou atualizar. */
function readRow(row: ParsedRow, refs: ReferenceResolver, errors: string[]): RowData {
  const v = row.values;
  const data: RowData = {};

  const name = text(v.name);
  if (name !== null) {
    if (name.length < 2 || name.length > 150) errors.push('Nome: entre 2 e 150 caracteres');
    else data.name = name;
  }
  const sku = text(v.sku);
  if (sku !== null) {
    try {
      data.sku = normalizeSku(sku);
    } catch {
      errors.push(`SKU "${sku}" inválido: até 40 caracteres (letras, números, ".", "_" ou "-")`);
    }
  }
  const barcodes = text(v.barcodes);
  if (barcodes !== null) {
    const codes = barcodes.split(/[;,|\n]+/).map((c) => c.trim()).filter(Boolean);
    const bad = codes.filter((c) => c.length < 4 || c.length > 40);
    if (bad.length) errors.push(`Código de barras inválido (4 a 40 caracteres): ${bad.join(', ')}`);
    else if (new Set(codes).size !== codes.length) errors.push('Códigos de barras repetidos na mesma linha');
    else if (codes.length > 20) errors.push('Máximo de 20 códigos de barras por produto');
    else data.barcodes = codes;
  }
  const category = text(v.category);
  if (category !== null) {
    const r = refs.category(category);
    if (r.error) errors.push(r.error);
    else data.categoryId = r.id;
  }
  const unit = text(v.unit);
  if (unit !== null) {
    const r = refs.unit(unit);
    if (r.error) errors.push(r.error);
    else data.unitOfMeasureId = r.id;
  }
  const supplier = text(v.supplier);
  if (supplier !== null) {
    const r = refs.supplier(supplier);
    if (r.error) errors.push(r.error);
    else data.preferredSupplierId = r.id;
  }

  const num = (field: ImportField, opts: { min?: number; max?: number; decimals: number; integer?: boolean }): number | undefined => {
    const n = parseNumber(v[field]);
    if (n === null) return undefined;
    const label = LABEL[field];
    if (Number.isNaN(n)) {
      errors.push(`${label}: "${String(v[field])}" não é um número`);
      return undefined;
    }
    if (opts.integer && !Number.isInteger(n)) {
      errors.push(`${label}: tem de ser um número inteiro`);
      return undefined;
    }
    if ((opts.min !== undefined && n < opts.min) || (opts.max !== undefined && n > opts.max)) {
      errors.push(`${label}: tem de estar entre ${opts.min ?? '-∞'} e ${opts.max ?? '∞'}`);
      return undefined;
    }
    return round(n, opts.decimals);
  };
  data.costPrice = num('costPrice', { min: 0, decimals: 4 });
  data.salePrice = num('salePrice', { min: 0, decimals: 4 });
  data.defaultMinStock = num('defaultMinStock', { min: 0, decimals: 3 });
  data.defaultMaxStock = num('defaultMaxStock', { min: 0, decimals: 3 });
  data.vatRate = num('vatRate', { min: 0, max: 100, decimals: 2 });
  data.expiryAlertDays = num('expiryAlertDays', { min: 0, max: 365, decimals: 0, integer: true });

  const tracks = parseBoolean(v.tracksExpiry);
  if (tracks === 'invalid') errors.push(`Controla Validade: use "Sim" ou "Não" (recebido "${String(v.tracksExpiry)}")`);
  else if (tracks !== null) data.tracksExpiry = tracks;

  const packagings = text(v.packagings);
  if (packagings !== null) {
    const parsed = parsePackagings(packagings);
    if (typeof parsed === 'string') errors.push(parsed);
    else data.packagings = parsed;
  }

  const brand = text(v.brand);
  if (brand !== null) {
    if (brand.length > 80) errors.push('Marca: até 80 caracteres');
    else data.brand = brand;
  }
  const description = text(v.description);
  if (description !== null) {
    if (description.length > 1000) errors.push('Descrição: até 1000 caracteres');
    else data.description = description;
  }
  return data;
}

const fmt = (value: unknown): string => {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'Sim' : 'Não';
  if (Array.isArray(value)) return value.length ? value.join('; ') : '—';
  if (typeof value === 'number') return new Intl.NumberFormat('pt-PT', { maximumFractionDigits: 4 }).format(value);
  return String(value);
};

/**
 * Valida todas as linhas: CREATE (SKU vazio ou inexistente), UPDATE (SKU existente, só as
 * células preenchidas alteram o produto), UNCHANGED (sem diferenças) ou ERROR (com motivos).
 */
export function validateImport(rows: ParsedRow[], lookups: ImportLookups): ImportRowResult[] {
  const refs = new ReferenceResolver(lookups);
  const seenSku = new Map<string, number>();
  const seenBarcode = new Map<string, number>();
  const results: ImportRowResult[] = [];

  for (const row of rows) {
    const errors: string[] = [];
    const warnings: string[] = [];
    const changes: string[] = [];
    const data = readRow(row, refs, errors);
    const existing = data.sku ? lookups.productsBySku.get(data.sku) : undefined;
    const result: ImportRowResult = {
      row: row.row,
      action: 'ERROR',
      sku: data.sku ?? text(row.values.sku),
      name: data.name ?? existing?.name ?? text(row.values.name),
      errors,
      warnings,
      changes,
    };

    if (data.sku) {
      const first = seenSku.get(data.sku);
      if (first) errors.push(`SKU repetido no ficheiro (já usado na linha ${first})`);
      else seenSku.set(data.sku, row.row);
    }
    for (const code of data.barcodes ?? []) {
      const first = seenBarcode.get(code);
      if (first) errors.push(`Código de barras ${code} repetido no ficheiro (linha ${first})`);
      else seenBarcode.set(code, row.row);
      const owner = lookups.barcodeOwners.get(code);
      if (owner && owner !== existing?.id) errors.push(`Código de barras ${code} já pertence a outro produto`);
    }

    if (!existing) {
      // ── Produto novo ──
      if (!data.name && text(row.values.name) === null) errors.push('Nome: obrigatório num produto novo');
      if (!data.categoryId && text(row.values.category) === null) errors.push('Categoria: obrigatória num produto novo');
      if (!data.unitOfMeasureId && text(row.values.unit) === null) errors.push('Unidade: obrigatória num produto novo');
      if (data.costPrice === undefined && parseNumber(row.values.costPrice) === null) errors.push('Preço de Custo: obrigatório num produto novo');
      const min = data.defaultMinStock ?? 0;
      if (data.defaultMaxStock !== undefined && data.defaultMaxStock <= min) errors.push('Stock Máximo: tem de ser superior ao Stock Mínimo');
      if (errors.length === 0) {
        result.action = 'CREATE';
        if (!data.sku) warnings.push('SKU gerado automaticamente a partir da categoria');
        result.create = {
          name: data.name!,
          ...(data.sku ? { sku: data.sku } : {}),
          categoryId: data.categoryId!,
          unitOfMeasureId: data.unitOfMeasureId!,
          costPrice: data.costPrice!,
          ...(data.salePrice !== undefined ? { salePrice: data.salePrice } : {}),
          ...(data.vatRate !== undefined ? { vatRate: data.vatRate } : {}),
          tracksExpiry: data.tracksExpiry ?? false,
          ...(data.expiryAlertDays !== undefined ? { expiryAlertDays: data.expiryAlertDays } : {}),
          defaultMinStock: min,
          ...(data.defaultMaxStock !== undefined ? { defaultMaxStock: data.defaultMaxStock } : {}),
          ...(data.brand ? { brand: data.brand } : {}),
          ...(data.description ? { description: data.description } : {}),
          ...(data.preferredSupplierId ? { preferredSupplierId: data.preferredSupplierId } : {}),
          ...(data.barcodes ? { barcodes: data.barcodes } : {}),
          ...(data.packagings ? { packagings: data.packagings } : {}),
        } as CreateProductDto;
      }
      results.push(result);
      continue;
    }

    // ── Produto existente (atualização) ──
    const dto: UpdateProductDto = {};
    const diff = <K extends keyof UpdateProductDto & keyof ExistingProduct>(key: K, label: string, next: ExistingProduct[K] | undefined, show?: (x: unknown) => string) => {
      if (next === undefined) return;
      const current = existing[key];
      const same = Array.isArray(current) && Array.isArray(next) ? [...current].sort().join('|') === [...next].sort().join('|') : current === next;
      if (same) return;
      (dto as Record<string, unknown>)[key] = next;
      const f = show ?? fmt;
      changes.push(`${label}: ${f(current)} → ${f(next)}`);
    };
    diff('name', 'Nome', data.name);
    diff('categoryId', 'Categoria', data.categoryId, (x) => refs.categoryName(String(x)));
    if (data.unitOfMeasureId !== undefined && data.unitOfMeasureId !== existing.unitOfMeasureId && existing.hasMovements) {
      errors.push('Unidade: não pode ser alterada porque o produto já tem movimentos de stock');
    } else diff('unitOfMeasureId', 'Unidade', data.unitOfMeasureId, (x) => refs.unitName(String(x)));
    diff('costPrice', 'Preço de Custo', data.costPrice);
    diff('salePrice', 'Preço de Venda', data.salePrice);
    diff('tracksExpiry', 'Controla Validade', data.tracksExpiry);
    diff('defaultMinStock', 'Stock Mínimo', data.defaultMinStock);
    diff('defaultMaxStock', 'Stock Máximo', data.defaultMaxStock);
    diff('vatRate', 'IVA (%)', data.vatRate);
    diff('expiryAlertDays', 'Dias de Alerta de Validade', data.expiryAlertDays);
    diff('brand', 'Marca', data.brand);
    diff('description', 'Descrição', data.description);
    diff('preferredSupplierId', 'Fornecedor Preferencial', data.preferredSupplierId, (x) => refs.supplierName(x as string | null));
    diff('barcodes', 'Códigos de Barras', data.barcodes);
    if (data.packagings !== undefined && formatPackagings(data.packagings) !== formatPackagings(existing.packagings)) {
      dto.packagings = data.packagings;
      changes.push(`Embalagens: ${formatPackagings(existing.packagings) || '—'} → ${formatPackagings(data.packagings) || '—'}`);
    }

    const min = data.defaultMinStock ?? existing.defaultMinStock;
    const max = data.defaultMaxStock !== undefined ? data.defaultMaxStock : existing.defaultMaxStock;
    if (max !== null && max <= min && (data.defaultMinStock !== undefined || data.defaultMaxStock !== undefined)) {
      errors.push('Stock Máximo: tem de ser superior ao Stock Mínimo');
    }
    if (existing.status !== 'ACTIVE') warnings.push('Produto inativo: os dados são atualizados mas continua inativo');

    if (errors.length) result.action = 'ERROR';
    else if (changes.length === 0) result.action = 'UNCHANGED';
    else {
      result.action = 'UPDATE';
      result.update = { productId: existing.id, dto };
    }
    results.push(result);
  }
  return results;
}

export function summarize(rows: ImportRowResult[]): Record<ImportAction, number> {
  const s: Record<ImportAction, number> = { CREATE: 0, UPDATE: 0, UNCHANGED: 0, ERROR: 0 };
  for (const r of rows) s[r.action] += 1;
  return s;
}
