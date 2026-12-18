import { ExportTable, pdfLayout, toPdf } from './table-export';

const USABLE = { portrait: 595.28 - 56, landscape: 841.89 - 56 };
const occupied = (widths: number[]) => widths.reduce((s, w) => s + w, 0) + widths.length * 8;

/** Colunas e valores do Kardex por Produto (o PDF saía cortado à direita) */
const kardex: ExportTable = {
  title: 'Kardex por Produto',
  meta: [],
  currency: 'AOA',
  timeZone: 'Africa/Luanda',
  columns: [
    { key: 'createdAt', label: 'Data/hora', type: 'datetime', width: 1.4 },
    { key: 'typeLabel', label: 'Tipo', width: 1.6 },
    { key: 'documentNumber', label: 'Documento', width: 1.3 },
    { key: 'lotNumber', label: 'Lote', width: 1 },
    { key: 'quantityIn', label: 'Entrada', type: 'number' },
    { key: 'quantityOut', label: 'Saída', type: 'number' },
    { key: 'balanceAfter', label: 'Saldo', type: 'number' },
    { key: 'unitCost', label: 'Custo unitário', type: 'money' },
    { key: 'value', label: 'Valor', type: 'money' },
    { key: 'userName', label: 'Utilizador', width: 1.4 },
    { key: 'notes', label: 'Observações', width: 2 },
  ],
  rows: [
    {
      createdAt: new Date('2026-12-17T13:57:00Z'),
      typeLabel: 'Stock Inicial',
      documentNumber: 'SI-0001-2026-000001',
      quantityIn: 95,
      balanceAfter: 95,
      unitCost: 16000,
      value: 1520000,
      userName: 'Administrador da Plataforma',
      notes: 'Stock inicial: listagem de 12/12/2026',
    },
    {
      createdAt: new Date('2026-12-17T13:59:00Z'),
      typeLabel: 'Expedição de Remessa',
      documentNumber: 'REM-0001-2026-000001',
      quantityOut: 20,
      balanceAfter: 75,
      unitCost: 16000,
      value: -320000,
      userName: 'Gestor Armazem Nice',
    },
  ],
  totals: { quantityIn: 95, quantityOut: 20, value: 1200000 },
};

describe('pdfLayout', () => {
  it('o Kardex cabe na largura da página, com espaço para o texto', () => {
    const { widths, fontSize } = pdfLayout(kardex, 'landscape');
    expect(widths).toHaveLength(11);
    expect(occupied(widths)).toBeLessThanOrEqual(USABLE.landscape + 0.01);
    expect(fontSize).toBe(7);
    // Observações e Utilizador não ficam espremidas
    expect(widths[10]).toBeGreaterThanOrEqual(60);
    expect(widths[9]).toBeGreaterThanOrEqual(45);
    // O valor monetário mais comprido cabe sem quebrar
    expect(widths[8]).toBeGreaterThanOrEqual('1 520 000,00'.length * 0.5 * fontSize);
  });

  it('respeita a proporção pedida entre colunas de texto', () => {
    const { widths } = pdfLayout(kardex, 'landscape');
    expect(widths[10] / widths[9]).toBeCloseTo(2 / 1.4, 1);
  });

  it('com só números, ocupa a largura toda sem a ultrapassar', () => {
    const table: ExportTable = {
      title: 'Números',
      meta: [],
      columns: [
        { key: 'a', label: 'A', type: 'integer' },
        { key: 'b', label: 'B', type: 'money' },
      ],
      rows: [{ a: 1, b: 2 }],
    };
    const { widths } = pdfLayout(table, 'portrait');
    expect(occupied(widths)).toBeCloseTo(USABLE.portrait, 1);
  });

  it('com valores enormes reduz a letra e, no limite, encolhe tudo dentro da página', () => {
    const columns = Array.from({ length: 16 }, (_, i) => ({ key: `c${i}`, label: `Valor muito comprido ${i}`, type: 'money' as const }));
    const row = Object.fromEntries(columns.map((c) => [c.key, 123456789012.34]));
    const { widths, fontSize } = pdfLayout({ title: 'Largo', meta: [], columns, rows: [row] }, 'landscape');
    expect(fontSize).toBeLessThan(7);
    expect(occupied(widths)).toBeLessThanOrEqual(USABLE.landscape + 0.01);
  });

  it('colunas sem largura definida (texto) partilham o espaço por igual', () => {
    const table: ExportTable = {
      title: 'Texto',
      meta: [],
      columns: [
        { key: 'a', label: 'Nome' },
        { key: 'b', label: 'Descrição' },
        { key: 'q', label: 'Qtd', type: 'number' },
      ],
      rows: [{ a: 'x', b: 'y', q: 1 }],
    };
    const { widths } = pdfLayout(table, 'portrait');
    expect(widths[0]).toBeCloseTo(widths[1], 5);
    expect(occupied(widths)).toBeCloseTo(USABLE.portrait, 1);
  });
});

describe('toPdf', () => {
  it('gera o PDF do Kardex', async () => {
    const pdf = await toPdf(kardex);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  });
});
