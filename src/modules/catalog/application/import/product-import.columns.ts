/**
 * UC-S05 A3 — Colunas do ficheiro de importação de produtos, pela ordem do modelo.
 * As 10 primeiras seguem a ordem da especificação; as restantes são opcionais.
 * O ficheiro é lido pelo nome do cabeçalho (não pela posição), por isso colunas trocadas
 * ou omitidas (as opcionais) também são aceites.
 */
export type ImportField =
  | 'name'
  | 'sku'
  | 'barcodes'
  | 'category'
  | 'unit'
  | 'costPrice'
  | 'salePrice'
  | 'tracksExpiry'
  | 'defaultMinStock'
  | 'defaultMaxStock'
  | 'vatRate'
  | 'expiryAlertDays'
  | 'brand'
  | 'description'
  | 'supplier'
  | 'packagings';

export interface ImportColumn {
  field: ImportField;
  header: string;
  /** Outros nomes de cabeçalho aceites */
  aliases: string[];
  /** Obrigatório para criar um produto novo (numa atualização, vazio = mantém o valor) */
  requiredOnCreate: boolean;
  format: string;
  example: string;
  width: number;
}

export const IMPORT_COLUMNS: ImportColumn[] = [
  { field: 'name', header: 'Nome', aliases: ['produto', 'nome do produto', 'designacao'], requiredOnCreate: true, format: 'Texto, 2 a 150 caracteres', example: 'Arroz Agulha 1kg', width: 34 },
  { field: 'sku', header: 'SKU', aliases: ['codigo', 'codigo interno', 'referencia', 'ref'], requiredOnCreate: false, format: 'Até 40 caracteres (letras, números, . _ -). Vazio = gerado pela categoria. SKU já existente = atualiza esse produto', example: 'ARR-0001', width: 16 },
  { field: 'barcodes', header: 'Códigos de Barras', aliases: ['codigo de barras', 'ean', 'barcode', 'codigos de barra'], requiredOnCreate: false, format: 'Vários separados por ";" (4 a 40 caracteres cada)', example: '5601234567890', width: 22 },
  { field: 'category', header: 'Categoria', aliases: ['familia'], requiredOnCreate: true, format: 'Código ou nome de uma categoria ativa; para subcategorias com nome repetido use "Pai > Filho"', example: 'Mercearia > Arroz', width: 24 },
  { field: 'unit', header: 'Unidade', aliases: ['unidade de medida', 'un', 'udm'], requiredOnCreate: true, format: 'Código ou nome de uma unidade de medida ativa', example: 'UN', width: 12 },
  { field: 'costPrice', header: 'Preço de Custo', aliases: ['custo', 'preco custo', 'preco de compra'], requiredOnCreate: true, format: 'Número ≥ 0 (ex.: 1250,50)', example: '850', width: 15 },
  { field: 'salePrice', header: 'Preço de Venda', aliases: ['pvp', 'preco venda'], requiredOnCreate: false, format: 'Número ≥ 0', example: '1100', width: 15 },
  { field: 'tracksExpiry', header: 'Controla Validade', aliases: ['validade', 'lote', 'controla lote'], requiredOnCreate: false, format: 'Sim ou Não (vazio = Não num produto novo)', example: 'Não', width: 17 },
  { field: 'defaultMinStock', header: 'Stock Mínimo', aliases: ['minimo', 'stock min'], requiredOnCreate: false, format: 'Número ≥ 0 (vazio = 0 num produto novo)', example: '20', width: 13 },
  { field: 'defaultMaxStock', header: 'Stock Máximo', aliases: ['maximo', 'stock max'], requiredOnCreate: false, format: 'Número superior ao mínimo', example: '200', width: 13 },
  { field: 'vatRate', header: 'IVA (%)', aliases: ['iva', 'taxa de iva', 'taxa iva'], requiredOnCreate: false, format: 'Número entre 0 e 100', example: '14', width: 10 },
  { field: 'expiryAlertDays', header: 'Dias de Alerta de Validade', aliases: ['dias de alerta', 'alerta validade'], requiredOnCreate: false, format: 'Inteiro entre 0 e 365 (vazio = 7 num produto novo)', example: '7', width: 14 },
  { field: 'brand', header: 'Marca', aliases: [], requiredOnCreate: false, format: 'Texto, até 80 caracteres', example: 'Tio Lucas', width: 18 },
  { field: 'description', header: 'Descrição', aliases: ['descricao do produto', 'observacoes'], requiredOnCreate: false, format: 'Texto, até 1000 caracteres', example: 'Arroz agulha embalado', width: 34 },
  { field: 'supplier', header: 'Fornecedor Preferencial', aliases: ['fornecedor'], requiredOnCreate: false, format: 'Código, NIF ou nome de um fornecedor', example: 'FOR-0001', width: 22 },
  { field: 'packagings', header: 'Embalagens', aliases: ['embalagens alternativas', 'embalagem'], requiredOnCreate: false, format: 'Nome=quantidade da unidade base, várias separadas por ";" (até 10). Numa atualização substituem as atuais', example: 'Caixa 12=12; Fardo 6=6', width: 26 },
];

/** Texto em minúsculas, sem acentos, asterisco nem pontuação (para comparar cabeçalhos e nomes). */
export function normalizeKey(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\*/g, '')
    .replace(/[^a-z0-9>]+/g, ' ')
    .trim();
}

const HEADER_INDEX = new Map<string, ImportField>();
for (const c of IMPORT_COLUMNS) {
  for (const label of [c.header, c.field, ...c.aliases]) HEADER_INDEX.set(normalizeKey(label), c.field);
}

export function fieldForHeader(header: string): ImportField | undefined {
  return HEADER_INDEX.get(normalizeKey(header));
}

export const MAX_IMPORT_ROWS = 2000;
export const MAX_IMPORT_BYTES = 3 * 1024 * 1024;
