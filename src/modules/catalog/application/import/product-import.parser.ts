import ExcelJS from 'exceljs';
import { InvalidDataError } from '@/shared/domain/errors/domain.error';
import { fieldForHeader, ImportField, MAX_IMPORT_ROWS } from './product-import.columns';

export type RawValue = string | number | boolean | Date | null;

export interface ParsedRow {
  /** Número da linha no ficheiro (1 = cabeçalho) */
  row: number;
  values: Partial<Record<ImportField, RawValue>>;
}

export interface ParsedFile {
  rows: ParsedRow[];
  /** Cabeçalhos não reconhecidos (ignorados) */
  ignoredHeaders: string[];
  /** Campos presentes no ficheiro */
  fields: ImportField[];
}

/** Lê um ficheiro .xlsx ou .csv (separador ";" ou ",", UTF-8) — primeira folha, primeira linha = cabeçalhos. */
export async function parseImportFile(buffer: Buffer, fileName: string): Promise<ParsedFile> {
  const lower = fileName.toLowerCase();
  let table: RawValue[][];
  if (lower.endsWith('.csv') || lower.endsWith('.txt')) table = parseCsv(buffer.toString('utf8'));
  else if (lower.endsWith('.xlsx')) table = await readXlsx(buffer);
  else throw new InvalidDataError('Formato não suportado: use um ficheiro Excel (.xlsx) ou CSV', 'IMPORT_FORMAT');
  return toRows(table);
}

function toRows(table: RawValue[][]): ParsedFile {
  const headerIndex = table.findIndex((r) => r.some((v) => v !== null && String(v).trim() !== ''));
  if (headerIndex < 0) throw new InvalidDataError('O ficheiro está vazio', 'IMPORT_EMPTY');
  const header = table[headerIndex] ?? [];
  const map = new Map<number, ImportField>();
  const ignoredHeaders: string[] = [];
  header.forEach((h, i) => {
    const text = h === null ? '' : String(h).trim();
    if (!text) return;
    const field = fieldForHeader(text);
    if (field && ![...map.values()].includes(field)) map.set(i, field);
    else ignoredHeaders.push(text);
  });
  if (!map.size) {
    throw new InvalidDataError('Cabeçalhos não reconhecidos: use o modelo de importação (primeira linha com Nome, SKU, Categoria…)', 'IMPORT_HEADERS');
  }

  const rows: ParsedRow[] = [];
  for (let i = headerIndex + 1; i < table.length; i++) {
    const cells = table[i] ?? [];
    const values: ParsedRow['values'] = {};
    let filled = false;
    for (const [col, field] of map) {
      const v = cells[col] ?? null;
      const empty = v === null || (typeof v === 'string' && v.trim() === '');
      values[field] = empty ? null : typeof v === 'string' ? v.trim() : v;
      if (!empty) filled = true;
    }
    if (filled) rows.push({ row: i + 1, values });
  }
  if (rows.length === 0) throw new InvalidDataError('O ficheiro não tem linhas de produtos', 'IMPORT_EMPTY');
  if (rows.length > MAX_IMPORT_ROWS) {
    throw new InvalidDataError(`O ficheiro tem ${rows.length} linhas; o máximo por importação é ${MAX_IMPORT_ROWS}`, 'IMPORT_TOO_MANY_ROWS');
  }
  return { rows, ignoredHeaders, fields: [...map.values()] };
}

async function readXlsx(buffer: Buffer): Promise<RawValue[][]> {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new InvalidDataError('Não foi possível ler o ficheiro Excel', 'IMPORT_UNREADABLE');
  }
  // Primeira folha visível que não seja de instruções/listas do modelo
  const sheet =
    workbook.worksheets.find((w) => w.state !== 'hidden' && !/instru|lista/i.test(w.name)) ?? workbook.worksheets[0];
  if (!sheet) throw new InvalidDataError('O ficheiro Excel não tem folhas', 'IMPORT_EMPTY');
  const table: RawValue[][] = [];
  sheet.eachRow({ includeEmpty: true }, (row, rowNumber) => {
    const values: RawValue[] = [];
    row.eachCell({ includeEmpty: true }, (cell, col) => {
      values[col - 1] = cellValue(cell.value);
    });
    table[rowNumber - 1] = values;
  });
  for (let i = 0; i < table.length; i++) table[i] ??= [];
  return table;
}

function cellValue(value: ExcelJS.CellValue): RawValue {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') return value;
  if (value instanceof Date) return value;
  if (typeof value === 'object') {
    if ('result' in value) return cellValue((value as ExcelJS.CellFormulaValue).result as ExcelJS.CellValue);
    if ('richText' in value) return (value as ExcelJS.CellRichTextValue).richText.map((r) => r.text).join('');
    if ('text' in value) return String((value as ExcelJS.CellHyperlinkValue).text);
    if ('error' in value) return null;
  }
  return String(value);
}

/** CSV simples com aspas; deteta o separador (";" ou ",") pela linha de cabeçalhos. */
export function parseCsv(text: string): RawValue[][] {
  const content = text.replace(/^﻿/, '');
  const firstLine = content.split(/\r?\n/, 1)[0] ?? '';
  const sep = (firstLine.match(/;/g)?.length ?? 0) >= (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: RawValue[][] = [];
  let row: RawValue[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (quoted) {
      if (ch === '"' && content[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === sep) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && content[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.map((r) => r.map((v) => (v === '' ? null : v)));
}
