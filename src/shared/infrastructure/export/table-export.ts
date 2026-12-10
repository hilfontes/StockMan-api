import ExcelJS from 'exceljs';
import PdfPrinter from 'pdfmake';
import type { Content, TableCell, TDocumentDefinitions } from 'pdfmake/interfaces';

/**
 * Exportação de tabelas para CSV, Excel (XLSX) e PDF, com cabeçalho (título, UN, filtros,
 * data/hora e utilizador que gerou — UC-S12 "Cabeçalho PDF"). Usada pelos relatórios e pela
 * auditoria. Funções puras: não acedem à base de dados.
 */
export type ExportColumnType = 'text' | 'integer' | 'number' | 'money' | 'percent' | 'date' | 'datetime';

export interface ExportColumn {
  key: string;
  label: string;
  type?: ExportColumnType;
  /** Casas decimais (number/money/percent); por omissão 2 (money/percent) ou 3 (number) */
  decimals?: number;
  /** Largura relativa no PDF (por omissão automática) */
  width?: number;
}

export interface ExportTable {
  title: string;
  subtitle?: string;
  /** Linhas do cabeçalho: UN, filtros, gerado em, gerado por */
  meta: Array<{ label: string; value: string }>;
  columns: ExportColumn[];
  rows: Array<Record<string, unknown>>;
  /** Linha de totais (chave da coluna → valor) */
  totals?: Record<string, unknown>;
  /** Moeda das colunas money (ex.: AOA) */
  currency?: string;
  /** Por omissão landscape quando há mais de 6 colunas */
  orientation?: 'portrait' | 'landscape';
  /** Notas no fim (ex.: "Resultado limitado a 10 000 linhas") */
  notes?: string[];
  /** Fuso horário para datas (ex.: Africa/Luanda) */
  timeZone?: string;
}

const MIME = {
  CSV: 'text/csv; charset=utf-8',
  XLSX: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  PDF: 'application/pdf',
} as const;

export type ExportFormat = keyof typeof MIME;

export function exportMimeType(format: ExportFormat): string {
  return MIME[format];
}

export function exportFileName(base: string, format: ExportFormat, date = new Date()): string {
  const slug = base
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();
  return `${slug || 'relatorio'}-${date.toISOString().slice(0, 10)}.${format.toLowerCase()}`;
}

export async function exportTable(table: ExportTable, format: ExportFormat): Promise<Buffer> {
  if (format === 'CSV') return toCsv(table);
  if (format === 'XLSX') return toXlsx(table);
  return toPdf(table);
}

// ─── Formatação ───────────────────────────────────────────────────────────────

function decimalsOf(column: ExportColumn): number {
  if (column.decimals !== undefined) return column.decimals;
  if (column.type === 'integer') return 0;
  if (column.type === 'number') return 3;
  return 2;
}

function asNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function asDate(value: unknown): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const d = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatNumberPt(n: number, decimals: number, trimZeros: boolean): string {
  const text = new Intl.NumberFormat('pt-PT', {
    minimumFractionDigits: trimZeros ? 0 : decimals,
    maximumFractionDigits: decimals,
  }).format(n);
  return text;
}

/** Texto apresentado (PDF e CSV) */
export function formatCell(column: ExportColumn, value: unknown, table: Pick<ExportTable, 'currency' | 'timeZone'>): string {
  const type = column.type ?? 'text';
  if (value === null || value === undefined || value === '') return '';
  switch (type) {
    case 'integer':
    case 'number': {
      const n = asNumber(value);
      return n === null ? String(value) : formatNumberPt(n, decimalsOf(column), type === 'number');
    }
    case 'money': {
      const n = asNumber(value);
      return n === null ? String(value) : formatNumberPt(n, decimalsOf(column), false);
    }
    case 'percent': {
      const n = asNumber(value);
      return n === null ? String(value) : `${formatNumberPt(n, decimalsOf(column), true)}%`;
    }
    case 'date': {
      const d = asDate(value);
      return d ? new Intl.DateTimeFormat('pt-PT', { timeZone: 'UTC', day: '2-digit', month: '2-digit', year: 'numeric' }).format(d) : String(value);
    }
    case 'datetime': {
      const d = asDate(value);
      return d
        ? new Intl.DateTimeFormat('pt-PT', { timeZone: table.timeZone, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d)
        : String(value);
    }
    default:
      return String(value);
  }
}

function headerLabel(column: ExportColumn, currency?: string): string {
  return column.type === 'money' && currency ? `${column.label} (${currency})` : column.label;
}

// ─── CSV ──────────────────────────────────────────────────────────────────────

/** CSV com BOM UTF-8 e separador ";" (Excel PT); números com vírgula decimal, sem separador de milhares. */
export function toCsv(table: ExportTable): Buffer {
  const cell = (value: string): string => {
    const safe = /^[=+\-@]/.test(value) && !/^-?\d/.test(value) ? `'${value}` : value;
    return /[";\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const csvValue = (column: ExportColumn, value: unknown): string => {
    const type = column.type ?? 'text';
    if (['integer', 'number', 'money', 'percent'].includes(type)) {
      const n = asNumber(value);
      if (n === null) return value === null || value === undefined ? '' : String(value);
      return String(Number(n.toFixed(decimalsOf(column)))).replace('.', ',');
    }
    return formatCell(column, value, table);
  };
  const lines = [table.columns.map((c) => cell(headerLabel(c, table.currency))).join(';')];
  for (const row of table.rows) lines.push(table.columns.map((c) => cell(csvValue(c, row[c.key]))).join(';'));
  if (table.totals) lines.push(table.columns.map((c, i) => cell(i === 0 && table.totals?.[c.key] === undefined ? 'Total' : csvValue(c, table.totals?.[c.key]))).join(';'));
  return Buffer.from(`﻿${lines.join('\r\n')}\r\n`, 'utf8');
}

// ─── Excel ────────────────────────────────────────────────────────────────────

export async function toXlsx(table: ExportTable): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'StockMan';
  workbook.created = new Date();
  const sheet = workbook.addWorksheet(table.title.slice(0, 31).replace(/[\\/?*[\]:]/g, ' '), {
    views: [{ state: 'frozen', ySplit: table.meta.length + 3 }],
  });

  sheet.addRow([table.title]).font = { bold: true, size: 14 };
  for (const m of table.meta) sheet.addRow([`${m.label}: ${m.value}`]).font = { color: { argb: 'FF475569' }, size: 10 };
  sheet.addRow([]);
  const header = sheet.addRow(table.columns.map((c) => headerLabel(c, table.currency)));
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.eachCell((c) => {
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2563EB' } };
    c.alignment = { vertical: 'middle', wrapText: true };
  });

  const toExcel = (column: ExportColumn, value: unknown): ExcelJS.CellValue => {
    const type = column.type ?? 'text';
    if (value === null || value === undefined || value === '') return null;
    if (['integer', 'number', 'money', 'percent'].includes(type)) return asNumber(value) ?? String(value);
    if (type === 'date' || type === 'datetime') return asDate(value) ?? String(value);
    return String(value);
  };
  for (const row of table.rows) sheet.addRow(table.columns.map((c) => toExcel(c, row[c.key])));
  if (table.totals) {
    const totals = sheet.addRow(table.columns.map((c, i) => (i === 0 && table.totals?.[c.key] === undefined ? 'Total' : toExcel(c, table.totals?.[c.key]))));
    totals.font = { bold: true };
    totals.eachCell((c) => (c.border = { top: { style: 'thin' } }));
  }

  table.columns.forEach((c, i) => {
    const col = sheet.getColumn(i + 1);
    const type = c.type ?? 'text';
    const d = decimalsOf(c);
    const fraction = d > 0 ? `.${'0'.repeat(d)}` : '';
    if (type === 'integer') col.numFmt = '#,##0';
    else if (type === 'number') col.numFmt = `#,##0${d > 0 ? `.${'#'.repeat(d)}` : ''}`;
    else if (type === 'money') col.numFmt = `#,##0${fraction}`;
    else if (type === 'percent') col.numFmt = `0${fraction}"%"`;
    else if (type === 'date') col.numFmt = 'dd/mm/yyyy';
    else if (type === 'datetime') col.numFmt = 'dd/mm/yyyy hh:mm';
    const longest = Math.max(c.label.length, ...table.rows.slice(0, 200).map((r) => formatCell(c, r[c.key], table).length));
    col.width = Math.min(60, Math.max(10, longest + 2));
  });
  for (const note of table.notes ?? []) sheet.addRow([note]).font = { italic: true, size: 9 };

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer as ArrayBuffer);
}

// ─── PDF ──────────────────────────────────────────────────────────────────────

let printer: PdfPrinter | null = null;

function getPrinter(): PdfPrinter {
  if (!printer) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const vfs = require('pdfmake/build/vfs_fonts.js') as Record<string, string>;
    const font = (name: string): Buffer => Buffer.from(vfs[name], 'base64');
    printer = new PdfPrinter({
      Roboto: {
        normal: font('Roboto-Regular.ttf'),
        bold: font('Roboto-Medium.ttf'),
        italics: font('Roboto-Italic.ttf'),
        bolditalics: font('Roboto-MediumItalic.ttf'),
      },
    });
  }
  return printer;
}

export function toPdf(table: ExportTable): Promise<Buffer> {
  const numeric = (c: ExportColumn) => ['integer', 'number', 'money', 'percent'].includes(c.type ?? 'text');
  const head: TableCell[] = table.columns.map((c) => ({
    text: headerLabel(c, table.currency),
    style: 'th',
    alignment: numeric(c) ? 'right' : 'left',
  }));
  const body: TableCell[][] = [head];
  for (const row of table.rows) {
    body.push(table.columns.map((c) => ({ text: formatCell(c, row[c.key], table), alignment: numeric(c) ? 'right' : 'left' })));
  }
  if (table.totals) {
    body.push(
      table.columns.map((c, i) => ({
        text: i === 0 && table.totals?.[c.key] === undefined ? 'Total' : formatCell(c, table.totals?.[c.key], table),
        bold: true,
        alignment: numeric(c) ? 'right' : 'left',
      })),
    );
  }
  const totalWeight = table.columns.reduce((s, c) => s + (c.width ?? 0), 0);
  const widths = table.columns.map((c) => (totalWeight > 0 && c.width ? `${((c.width / totalWeight) * 100).toFixed(2)}%` : '*'));
  const orientation = table.orientation ?? (table.columns.length > 6 ? 'landscape' : 'portrait');

  const content: Content[] = [
    { text: table.title, style: 'title' },
    ...(table.subtitle ? [{ text: table.subtitle, style: 'subtitle' } as Content] : []),
    {
      columns: [
        {
          stack: table.meta.map((m) => ({ text: [{ text: `${m.label}: `, bold: true }, m.value], style: 'meta' })),
        },
      ],
      margin: [0, 0, 0, 10],
    },
    table.rows.length === 0
      ? { text: 'Sem resultados para os filtros indicados.', italics: true, margin: [0, 10, 0, 0] }
      : {
          table: { headerRows: 1, widths, body, dontBreakRows: true },
          layout: {
            fillColor: (rowIndex: number) => (rowIndex === 0 ? '#2563EB' : rowIndex % 2 === 0 ? '#F1F5F9' : null),
            hLineColor: () => '#CBD5E1',
            vLineColor: () => '#CBD5E1',
            hLineWidth: (i: number, node: { table: { body: unknown[] } }) => (i === 0 || i === 1 || i === node.table.body.length ? 0.8 : 0.3),
            vLineWidth: () => 0,
            paddingTop: () => 3,
            paddingBottom: () => 3,
          },
        },
    ...(table.notes ?? []).map((n) => ({ text: n, style: 'note' }) as Content),
  ];

  const generatedAt = table.meta.find((m) => /gerado em/i.test(m.label))?.value ?? '';
  const doc: TDocumentDefinitions = {
    pageSize: 'A4',
    pageOrientation: orientation,
    pageMargins: [28, 32, 28, 36],
    info: { title: table.title, creator: 'StockMan', producer: 'StockMan' },
    defaultStyle: { font: 'Roboto', fontSize: table.columns.length > 10 ? 7 : 8, color: '#0F172A' },
    styles: {
      title: { fontSize: 15, bold: true, color: '#1E3A8A', margin: [0, 0, 0, 2] },
      subtitle: { fontSize: 10, color: '#475569', margin: [0, 0, 0, 6] },
      meta: { fontSize: 8, color: '#334155', margin: [0, 1, 0, 0] },
      th: { bold: true, color: '#FFFFFF' },
      note: { fontSize: 7, italics: true, color: '#64748B', margin: [0, 6, 0, 0] },
    },
    footer: (currentPage: number, pageCount: number) => ({
      columns: [
        { text: `StockMan · ${table.title}${generatedAt ? ` · ${generatedAt}` : ''}`, fontSize: 7, color: '#64748B' },
        { text: `Página ${currentPage} de ${pageCount}`, alignment: 'right', fontSize: 7, color: '#64748B' },
      ],
      margin: [28, 10, 28, 0],
    }),
    content,
  };

  return new Promise<Buffer>((resolve, reject) => {
    const pdf = getPrinter().createPdfKitDocument(doc);
    const chunks: Buffer[] = [];
    pdf.on('data', (chunk: Buffer) => chunks.push(chunk));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
    pdf.end();
  });
}
