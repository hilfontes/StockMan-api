import ExcelJS from 'exceljs';
import { parseCsv, parseImportFile } from './product-import.parser';
import { ExistingProduct, ImportLookups, parseBoolean, parseNumber, parsePackagings, validateImport } from './product-import.validator';

const CAT_MERC = 'c-merc';
const CAT_ARROZ = 'c-arroz';
const CAT_ARROZ2 = 'c-arroz-2';

function lookups(overrides: Partial<ImportLookups> = {}): ImportLookups {
  const existing: ExistingProduct = {
    id: 'p1', sku: 'ARR-0001', name: 'Arroz 1kg', categoryId: CAT_ARROZ, unitOfMeasureId: 'u-un', preferredSupplierId: null,
    description: null, brand: null, costPrice: 850, salePrice: 1100, vatRate: null, tracksExpiry: false, expiryAlertDays: 7,
    defaultMinStock: 10, defaultMaxStock: 100, barcodes: ['5601111111111'], packagings: [{ name: 'Fardo 10', factor: 10 }], hasMovements: true, status: 'ACTIVE',
  };
  return {
    categories: [
      { id: CAT_MERC, code: 'MERC', name: 'Mercearia', parentId: null, status: 'ACTIVE' },
      { id: CAT_ARROZ, code: null, name: 'Arroz', parentId: CAT_MERC, status: 'ACTIVE' },
      { id: 'c-bebidas', code: 'BEB', name: 'Bebidas', parentId: null, status: 'ACTIVE' },
      { id: CAT_ARROZ2, code: null, name: 'Arroz', parentId: 'c-bebidas', status: 'ACTIVE' },
      { id: 'c-old', code: 'OLD', name: 'Antiga', parentId: null, status: 'INACTIVE' },
    ],
    units: [
      { id: 'u-un', code: 'UN', name: 'Unidade', status: 'ACTIVE' },
      { id: 'u-kg', code: 'KG', name: 'Quilograma', status: 'ACTIVE' },
    ],
    suppliers: [{ id: 's1', code: 'FOR-0001', nif: '5000000001', name: 'Distribuidora Luanda', status: 'ACTIVE' }],
    productsBySku: new Map([[existing.sku, existing]]),
    barcodeOwners: new Map([['5601111111111', 'p1']]),
    ...overrides,
  };
}

describe('Importação de produtos — conversões', () => {
  it('lê números em formato PT e EN', () => {
    expect(parseNumber('1.250,50')).toBe(1250.5);
    expect(parseNumber('1,250.50')).toBe(1250.5);
    expect(parseNumber('12,5')).toBe(12.5);
    expect(parseNumber('1.250')).toBe(1250);
    expect(parseNumber('1.5')).toBe(1.5);
    expect(parseNumber('850 Kz')).toBe(850);
    expect(parseNumber(42)).toBe(42);
    expect(parseNumber('')).toBeNull();
    expect(parseNumber('abc')).toBeNaN();
  });

  it('lê Sim/Não', () => {
    expect(parseBoolean('Sim')).toBe(true);
    expect(parseBoolean('não')).toBe(false);
    expect(parseBoolean('N')).toBe(false);
    expect(parseBoolean(null)).toBeNull();
    expect(parseBoolean('talvez')).toBe('invalid');
  });

  it('lê CSV com ";" e aspas', () => {
    expect(parseCsv('﻿Nome;SKU\n"Arroz; 1kg";A1\r\nFeijão;"B""2"\n')).toEqual([
      ['Nome', 'SKU'],
      ['Arroz; 1kg', 'A1'],
      ['Feijão', 'B"2'],
    ]);
  });

  it('reconhece os cabeçalhos do modelo (com asterisco, sem acentos ou trocados) e ignora os desconhecidos', async () => {
    const parsed = await parseImportFile(Buffer.from('preco de custo;Nome *;Cor;Categoria\n10;Sal;Azul;MERC\n;;;\n'), 'p.csv');
    expect(parsed.fields.sort()).toEqual(['category', 'costPrice', 'name']);
    expect(parsed.ignoredHeaders).toEqual(['Cor']);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]).toEqual({ row: 2, values: { costPrice: '10', name: 'Sal', category: 'MERC' } });
  });

  it('lê ficheiros Excel', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Produtos');
    ws.addRow(['Nome *', 'SKU', 'Preço de Custo *']);
    ws.addRow(['Óleo 1L', 'OLE-1', 1500.5]);
    const parsed = await parseImportFile(Buffer.from(await wb.xlsx.writeBuffer()), 'p.xlsx');
    expect(parsed.rows[0]?.values).toEqual({ name: 'Óleo 1L', sku: 'OLE-1', costPrice: 1500.5 });
  });

  it('recusa formatos não suportados', async () => {
    await expect(parseImportFile(Buffer.from('x'), 'p.pdf')).rejects.toThrow('Formato não suportado');
  });
});

describe('Importação de produtos — validação', () => {
  it('cria um produto novo com referências por código, nome ou caminho', () => {
    const [r] = validateImport(
      [{ row: 2, values: { name: 'Arroz Basmati', category: 'Mercearia > Arroz', unit: 'quilograma', costPrice: '1.200,00', tracksExpiry: 'Sim', supplier: '5000000001' } }],
      lookups(),
    );
    expect(r?.errors).toEqual([]);
    expect(r?.action).toBe('CREATE');
    expect(r?.create).toMatchObject({ name: 'Arroz Basmati', categoryId: CAT_ARROZ, unitOfMeasureId: 'u-kg', costPrice: 1200, tracksExpiry: true, defaultMinStock: 0, preferredSupplierId: 's1' });
    expect(r?.warnings[0]).toMatch(/SKU gerado/);
  });

  it('exige os campos obrigatórios num produto novo e aponta nomes de categoria ambíguos ou inativos', () => {
    const rows = validateImport(
      [
        { row: 2, values: { name: 'Sem dados' } },
        { row: 3, values: { name: 'Ambíguo', category: 'Arroz', unit: 'UN', costPrice: 1 } },
        { row: 4, values: { name: 'Inativa', category: 'OLD', unit: 'UN', costPrice: 1 } },
      ],
      lookups(),
    );
    expect(rows[0]?.errors).toEqual(expect.arrayContaining([expect.stringMatching(/Categoria/), expect.stringMatching(/Unidade/), expect.stringMatching(/Preço de Custo/)]));
    expect(rows[1]?.errors[0]).toMatch(/Há 2 categorias "Arroz"/);
    expect(rows[2]?.errors[0]).toMatch(/inativa/);
    expect(rows.every((r) => r.action === 'ERROR')).toBe(true);
  });

  it('atualiza só as células preenchidas e lista as alterações', () => {
    const [r] = validateImport([{ row: 2, values: { sku: 'arr-0001', costPrice: 900, brand: 'Tio Lucas' } }], lookups());
    expect(r?.action).toBe('UPDATE');
    expect(r?.update).toEqual({ productId: 'p1', dto: { costPrice: 900, brand: 'Tio Lucas' } });
    expect(r?.changes).toEqual(['Preço de Custo: 850 → 900', 'Marca: — → Tio Lucas']);
  });

  it('marca linhas sem diferenças como sem alterações', () => {
    const [r] = validateImport([{ row: 2, values: { sku: 'ARR-0001', name: 'Arroz 1kg', costPrice: '850' } }], lookups());
    expect(r?.action).toBe('UNCHANGED');
  });

  it('não altera a unidade de um produto com movimentos', () => {
    const [r] = validateImport([{ row: 2, values: { sku: 'ARR-0001', unit: 'KG' } }], lookups());
    expect(r?.action).toBe('ERROR');
    expect(r?.errors[0]).toMatch(/movimentos/);
  });

  it('deteta SKU e códigos de barras repetidos no ficheiro ou já usados', () => {
    const rows = validateImport(
      [
        { row: 2, values: { name: 'Produto A', sku: 'NOVO-1', category: 'MERC', unit: 'UN', costPrice: 1, barcodes: '7890000000001' } },
        { row: 3, values: { name: 'Produto B', sku: 'novo-1', category: 'MERC', unit: 'UN', costPrice: 1 } },
        { row: 4, values: { name: 'Produto C', category: 'MERC', unit: 'UN', costPrice: 1, barcodes: '7890000000001; 5601111111111' } },
      ],
      lookups(),
    );
    expect(rows[0]?.action).toBe('CREATE');
    expect(rows[1]?.errors).toContain('SKU repetido no ficheiro (já usado na linha 2)');
    expect(rows[2]?.errors).toEqual([
      'Código de barras 7890000000001 repetido no ficheiro (linha 2)',
      'Código de barras 5601111111111 já pertence a outro produto',
    ]);
  });

  it('valida números, intervalos e máximo > mínimo', () => {
    const [r] = validateImport(
      [{ row: 2, values: { name: 'X', category: 'MERC', unit: 'UN', costPrice: '-5', vatRate: '120', expiryAlertDays: '2,5', tracksExpiry: 'talvez', defaultMinStock: 10, defaultMaxStock: 5 } }],
      lookups(),
    );
    expect(r?.errors).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^Preço de Custo: tem de estar entre 0/),
        expect.stringMatching(/^IVA \(%\): tem de estar entre 0 e 100/),
        'Dias de Alerta de Validade: tem de ser um número inteiro',
        expect.stringMatching(/^Controla Validade/),
        'Stock Máximo: tem de ser superior ao Stock Mínimo',
      ]),
    );
  });

  it("lê e valida as embalagens (Nome=quantidade)", () => {
    expect(parsePackagings("Caixa 12=12; Fardo 6: 6 ; Palete=1.200")).toEqual([
      { name: "Caixa 12", factor: 12 },
      { name: "Fardo 6", factor: 6 },
      { name: "Palete", factor: 1200 },
    ]);
    expect(parsePackagings("Meia caixa=0,5")).toEqual([{ name: "Meia caixa", factor: 0.5 }]);
    expect(parsePackagings("Caixa")).toMatch(/formato Nome=quantidade/);
    expect(parsePackagings("Caixa=0")).toMatch(/maior que 0/);
    expect(parsePackagings("Caixa=2; caixa=3")).toMatch(/repetida/);
  });

  it("cria com embalagens e substitui-as numa atualização", () => {
    const rows = validateImport(
      [
        { row: 2, values: { name: "Óleo 1L", category: "MERC", unit: "UN", costPrice: 1500, packagings: "Caixa 12=12" } },
        { row: 3, values: { sku: "ARR-0001", packagings: "Fardo 10=10" } },
        { row: 4, values: { sku: "ARR-0001", packagings: "Saco 25=25" } },
      ],
      lookups(),
    );
    expect(rows[0]?.create?.packagings).toEqual([{ name: "Caixa 12", factor: 12 }]);
    expect(rows[1]?.action).toBe("UNCHANGED");
    expect(rows[2]?.errors[0]).toMatch(/SKU repetido/);
    const [u] = validateImport([{ row: 2, values: { sku: "ARR-0001", packagings: "Saco 25=25" } }], lookups());
    expect(u?.update?.dto.packagings).toEqual([{ name: "Saco 25", factor: 25 }]);
    expect(u?.changes).toEqual(["Embalagens: Fardo 10=10 → Saco 25=25"]);
  });
});
