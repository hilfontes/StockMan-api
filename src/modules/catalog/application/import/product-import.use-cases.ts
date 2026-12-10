import { Inject, Injectable } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { DomainError, InvalidDataError } from '@/shared/domain/errors/domain.error';
import { ProductImportPrismaLookup } from '../../infrastructure/product-import.prisma-lookup';
import { CreateProductUseCase, UpdateProductUseCase } from '../use-cases/product.use-cases';
import { IMPORT_COLUMNS, MAX_IMPORT_BYTES, MAX_IMPORT_ROWS } from './product-import.columns';
import { parseImportFile } from './product-import.parser';
import { formatPackagings, ImportAction, ImportRowResult, summarize, validateImport } from './product-import.validator';

export interface ImportFile {
  buffer: Buffer;
  originalname: string;
  size: number;
}

export type ImportRowView = Omit<ImportRowResult, 'create' | 'update'>;

export interface ImportPreview {
  fileName: string;
  totalRows: number;
  summary: Record<ImportAction, number>;
  ignoredHeaders: string[];
  rows: ImportRowView[];
}

export interface ImportOutcome extends ImportPreview {
  created: number;
  updated: number;
  failed: number;
}

const view = ({ create: _c, update: _u, ...rest }: ImportRowResult): ImportRowView => rest;

function assertFile(file: ImportFile | undefined): ImportFile {
  if (!file?.buffer?.length) throw new InvalidDataError('Selecione o ficheiro a importar', 'IMPORT_NO_FILE');
  if (file.size > MAX_IMPORT_BYTES) throw new InvalidDataError('O ficheiro excede 3 MB', 'IMPORT_TOO_LARGE');
  return file;
}

/** UC-S05 A3 — Modelo de importação (.xlsx): folha Produtos + Instruções + Listas (categorias, unidades, fornecedores). */
@Injectable()
export class ProductImportTemplateUseCase {
  constructor(private readonly lookup: ProductImportPrismaLookup) {}

  async execute(actor: AuthContext, withProducts: boolean): Promise<{ data: Buffer; fileName: string }> {
    const organizationId = AccessPolicy.organizationOf(actor);
    AccessPolicy.assertCanManageCatalog(actor);
    const data = await this.lookup.load(organizationId);
    const categoryById = new Map(data.categories.map((c) => [c.id, c]));
    const categoryLabel = (id: string): string => {
      const c = categoryById.get(id);
      if (!c) return '';
      const parent = c.parentId ? categoryById.get(c.parentId) : undefined;
      return c.code ?? (parent ? `${parent.name} > ${c.name}` : c.name);
    };

    const wb = new ExcelJS.Workbook();
    wb.creator = 'StockMan';
    const sheet = wb.addWorksheet('Produtos', { views: [{ state: 'frozen', ySplit: 1 }] });
    sheet.columns = IMPORT_COLUMNS.map((c) => ({ header: c.requiredOnCreate ? `${c.header} *` : c.header, key: c.field, width: c.width }));
    const header = sheet.getRow(1);
    header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    header.height = 22;
    header.eachCell((cell, col) => {
      const required = IMPORT_COLUMNS[col - 1]?.requiredOnCreate;
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: required ? 'FF1D4ED8' : 'FF2563EB' } };
      cell.alignment = { vertical: 'middle' };
      cell.note = IMPORT_COLUMNS[col - 1]?.format ?? '';
    });

    if (withProducts) {
      const suppliers = new Map(data.suppliers.map((s) => [s.id, s.code]));
      const units = new Map(data.units.map((u) => [u.id, u.code]));
      for (const p of [...data.productsBySku.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt'))) {
        sheet.addRow({
          name: p.name,
          sku: p.sku,
          barcodes: p.barcodes.join('; '),
          category: categoryLabel(p.categoryId),
          unit: units.get(p.unitOfMeasureId) ?? '',
          costPrice: p.costPrice,
          salePrice: p.salePrice,
          tracksExpiry: p.tracksExpiry ? 'Sim' : 'Não',
          defaultMinStock: p.defaultMinStock,
          defaultMaxStock: p.defaultMaxStock,
          vatRate: p.vatRate,
          expiryAlertDays: p.expiryAlertDays,
          brand: p.brand,
          description: p.description,
          supplier: p.preferredSupplierId ? suppliers.get(p.preferredSupplierId) ?? '' : '',
          packagings: formatPackagings(p.packagings),
        });
      }
    }

    // Listas de valores válidos (também usadas nas listas pendentes da folha Produtos)
    const lists = wb.addWorksheet('Listas');
    lists.columns = [
      { header: 'Categorias (código ou caminho)', key: 'category', width: 36 },
      { header: 'Unidades', key: 'unit', width: 14 },
      { header: 'Nome da unidade', key: 'unitName', width: 22 },
      { header: 'Fornecedores (código)', key: 'supplier', width: 22 },
      { header: 'Nome do fornecedor', key: 'supplierName', width: 32 },
      { header: 'Sim/Não', key: 'yesNo', width: 10 },
    ];
    lists.getRow(1).font = { bold: true };
    const activeCategories = data.categories.filter((c) => c.status === 'ACTIVE').map((c) => categoryLabel(c.id)).sort((a, b) => a.localeCompare(b, 'pt'));
    const activeUnits = data.units.filter((u) => u.status === 'ACTIVE');
    const activeSuppliers = data.suppliers.filter((s) => s.status === 'ACTIVE');
    const max = Math.max(activeCategories.length, activeUnits.length, activeSuppliers.length, 2);
    for (let i = 0; i < max; i++) {
      lists.addRow({
        category: activeCategories[i] ?? null,
        unit: activeUnits[i]?.code ?? null,
        unitName: activeUnits[i]?.name ?? null,
        supplier: activeSuppliers[i]?.code ?? null,
        supplierName: activeSuppliers[i]?.name ?? null,
        yesNo: ['Sim', 'Não'][i] ?? null,
      });
    }
    const lastRow = Math.max(sheet.rowCount, 1) + MAX_IMPORT_ROWS;
    const listRef = (col: string, count: number) => [`Listas!$${col}$2:$${col}$${Math.max(count, 1) + 1}`];
    const column = (field: string) => IMPORT_COLUMNS.findIndex((c) => c.field === field) + 1;
    for (let r = 2; r <= lastRow; r++) {
      const row = sheet.getRow(r);
      if (activeCategories.length) row.getCell(column('category')).dataValidation = { type: 'list', allowBlank: true, showErrorMessage: false, formulae: listRef('A', activeCategories.length) };
      if (activeUnits.length) row.getCell(column('unit')).dataValidation = { type: 'list', allowBlank: true, showErrorMessage: false, formulae: listRef('B', activeUnits.length) };
      row.getCell(column('tracksExpiry')).dataValidation = { type: 'list', allowBlank: true, formulae: ['"Sim,Não"'] };
      if (activeSuppliers.length) row.getCell(column('supplier')).dataValidation = { type: 'list', allowBlank: true, showErrorMessage: false, formulae: listRef('D', activeSuppliers.length) };
      for (const f of ['costPrice', 'salePrice', 'defaultMinStock', 'defaultMaxStock']) {
        row.getCell(column(f)).numFmt = '#,##0.00';
      }
    }

    const help = wb.addWorksheet('Instruções');
    help.columns = [
      { header: 'Coluna', key: 'header', width: 28 },
      { header: 'Obrigatória', key: 'required', width: 22 },
      { header: 'Formato', key: 'format', width: 80 },
      { header: 'Exemplo', key: 'example', width: 22 },
    ];
    help.getRow(1).font = { bold: true };
    IMPORT_COLUMNS.forEach((c) =>
      help.addRow({ header: c.header, required: c.requiredOnCreate ? 'Sim (produto novo)' : 'Não', format: c.format, example: c.example }),
    );
    help.addRow({});
    for (const line of [
      'Preencha a folha "Produtos": uma linha por produto, a partir da linha 2. Não altere os cabeçalhos.',
      'SKU vazio ou inexistente → cria um produto novo. SKU já existente → atualiza esse produto.',
      'Numa atualização, as células vazias mantêm o valor atual; os códigos de barras indicados substituem os atuais.',
      'A unidade de medida não pode ser alterada em produtos que já têm movimentos de stock.',
      `Máximo de ${MAX_IMPORT_ROWS} linhas por ficheiro (3 MB). Também é aceite CSV com separador ";" e os mesmos cabeçalhos.`,
      'Antes de importar, o StockMan mostra uma pré-visualização com as linhas novas, a atualizar e com erros.',
    ]) {
      help.addRow({ header: line }).font = { italic: true };
    }

    const buffer = Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer);
    return { data: buffer, fileName: withProducts ? 'produtos-stockman.xlsx' : 'modelo-importacao-produtos.xlsx' };
  }
}

/** UC-S05 A3 passo 3 — Pré-visualização (nada é gravado). */
@Injectable()
export class PreviewProductImportUseCase {
  constructor(private readonly lookup: ProductImportPrismaLookup) {}

  async execute(actor: AuthContext, input: ImportFile | undefined): Promise<ImportPreview> {
    const { preview } = await this.analyse(actor, input);
    return { ...preview, rows: preview.rows.map(view) };
  }

  /** Usado também pela importação: volta a validar o ficheiro com os dados atuais. */
  async analyse(actor: AuthContext, input: ImportFile | undefined): Promise<{ organizationId: string; preview: Omit<ImportPreview, 'rows'> & { rows: ImportRowResult[] } }> {
    const organizationId = AccessPolicy.organizationOf(actor);
    AccessPolicy.assertCanManageCatalog(actor);
    const file = assertFile(input);
    const parsed = await parseImportFile(file.buffer, file.originalname);
    const rows = validateImport(parsed.rows, await this.lookup.load(organizationId));
    return {
      organizationId,
      preview: { fileName: file.originalname, totalRows: rows.length, summary: summarize(rows), ignoredHeaders: parsed.ignoredHeaders, rows },
    };
  }
}

/** UC-S05 A3 passo 4 — Importa as linhas válidas; as linhas com erro ficam no relatório. */
@Injectable()
export class ImportProductsUseCase {
  constructor(
    private readonly preview: PreviewProductImportUseCase,
    private readonly createUc: CreateProductUseCase,
    private readonly updateUc: UpdateProductUseCase,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
  ) {}

  async execute(actor: AuthContext, input: ImportFile | undefined): Promise<ImportOutcome> {
    const { organizationId, preview } = await this.preview.analyse(actor, input);
    let created = 0;
    let updated = 0;
    let failed = 0;
    for (const row of preview.rows) {
      try {
        if (row.action === 'CREATE' && row.create) {
          const product = await this.createUc.execute(actor, row.create);
          row.sku = product.sku;
          created++;
        } else if (row.action === 'UPDATE' && row.update) {
          await this.updateUc.execute(actor, row.update.productId, row.update.dto);
          updated++;
        }
      } catch (error: unknown) {
        // Ex.: SKU ou código de barras gravado por outro utilizador entretanto
        row.action = 'ERROR';
        row.errors.push(error instanceof DomainError || error instanceof Error ? error.message : 'Erro ao gravar a linha');
        failed++;
      }
    }
    const summary = summarize(preview.rows);
    await this.audit.record({
      organizationId,
      userId: actor.userId,
      action: 'PRODUCTS_IMPORTED',
      entityType: 'Product',
      details: { fileName: preview.fileName, rows: preview.totalRows, created, updated, unchanged: summary.UNCHANGED, errors: summary.ERROR },
    });
    return { ...preview, summary, rows: preview.rows.map(view), created, updated, failed };
  }
}
