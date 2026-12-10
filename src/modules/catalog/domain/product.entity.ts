import { RecordStatus } from '@/shared/domain/auth-context';
import { BusinessRuleViolationError, InvalidDataError } from '@/shared/domain/errors/domain.error';
import { optionalText, requiredText } from '@/shared/domain/value-objects/code';

export interface ProductPackaging {
  name: string;
  factor: number;
}

export interface ProductProps {
  id: string;
  organizationId: string;
  categoryId: string;
  unitOfMeasureId: string;
  preferredSupplierId: string | null;
  sku: string;
  name: string;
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
  packagings: ProductPackaging[];
  hasMovements: boolean;
  status: RecordStatus;
  createdAt: Date;
  updatedAt: Date;
}

export type ProductDetails = Partial<
  Pick<
    ProductProps,
    | 'categoryId'
    | 'unitOfMeasureId'
    | 'preferredSupplierId'
    | 'name'
    | 'description'
    | 'brand'
    | 'costPrice'
    | 'salePrice'
    | 'vatRate'
    | 'tracksExpiry'
    | 'expiryAlertDays'
    | 'defaultMinStock'
    | 'defaultMaxStock'
    | 'barcodes'
    | 'packagings'
  >
>;

export interface CostChange {
  oldCost: number;
  newCost: number;
}

const SKU_RE = /^[A-Z0-9][A-Z0-9._-]{0,39}$/;

export function normalizeSku(sku: string): string {
  const value = sku?.trim().toUpperCase() ?? '';
  if (!SKU_RE.test(value)) {
    throw new InvalidDataError('SKU inválido: até 40 caracteres (letras, números, ".", "_" ou "-")', 'INVALID_SKU');
  }
  return value;
}

/** UC-S05 — Produto do catálogo da Organização. NÃO tem imagem. */
export class Product {
  private pendingCostChange: CostChange | null = null;

  private constructor(private props: ProductProps) {}

  static create(input: { organizationId: string; sku: string; name: string; categoryId: string; unitOfMeasureId: string; costPrice: number } & ProductDetails, id: string): Product {
    const now = new Date();
    const product = new Product({
      id,
      organizationId: input.organizationId,
      categoryId: input.categoryId,
      unitOfMeasureId: input.unitOfMeasureId,
      preferredSupplierId: null,
      sku: normalizeSku(input.sku),
      name: requiredText(input.name, 'O nome'),
      description: null,
      brand: null,
      costPrice: 0,
      salePrice: null,
      vatRate: null,
      tracksExpiry: false,
      expiryAlertDays: 7,
      defaultMinStock: 0,
      defaultMaxStock: null,
      barcodes: [],
      packagings: [],
      hasMovements: false,
      status: 'ACTIVE',
      createdAt: now,
      updatedAt: now,
    });
    product.apply(input);
    product.pendingCostChange = null; // custo inicial não gera histórico
    return product;
  }

  static restore(props: ProductProps): Product {
    return new Product({ ...props, barcodes: [...props.barcodes], packagings: [...props.packagings] });
  }

  update(changes: ProductDetails & { sku?: string }): void {
    if (changes.sku !== undefined && normalizeSku(changes.sku) !== this.props.sku) {
      this.assertNoMovements('SKU');
      this.props.sku = normalizeSku(changes.sku);
    }
    if (changes.unitOfMeasureId !== undefined && changes.unitOfMeasureId !== this.props.unitOfMeasureId) {
      this.assertNoMovements('unidade de medida base');
    }
    this.apply(changes);
  }

  private apply(changes: ProductDetails): void {
    const p = this.props;
    if (changes.name !== undefined) p.name = requiredText(changes.name, 'O nome');
    if (changes.categoryId !== undefined) p.categoryId = changes.categoryId;
    if (changes.unitOfMeasureId !== undefined) p.unitOfMeasureId = changes.unitOfMeasureId;
    if (changes.preferredSupplierId !== undefined) p.preferredSupplierId = changes.preferredSupplierId;
    if (changes.description !== undefined) p.description = optionalText(changes.description);
    if (changes.brand !== undefined) p.brand = optionalText(changes.brand);
    if (changes.costPrice !== undefined) {
      if (changes.costPrice < 0) throw new InvalidDataError('O preço de custo não pode ser negativo', 'INVALID_COST');
      if (changes.costPrice !== p.costPrice) {
        this.pendingCostChange = { oldCost: this.pendingCostChange?.oldCost ?? p.costPrice, newCost: changes.costPrice };
        p.costPrice = changes.costPrice;
      }
    }
    if (changes.salePrice !== undefined) {
      if (changes.salePrice !== null && changes.salePrice < 0) throw new InvalidDataError('O preço de venda não pode ser negativo', 'INVALID_PRICE');
      p.salePrice = changes.salePrice;
    }
    if (changes.vatRate !== undefined) p.vatRate = changes.vatRate;
    if (changes.tracksExpiry !== undefined) p.tracksExpiry = changes.tracksExpiry;
    if (changes.expiryAlertDays !== undefined) p.expiryAlertDays = Math.max(0, Math.trunc(changes.expiryAlertDays));
    if (changes.defaultMinStock !== undefined) p.defaultMinStock = changes.defaultMinStock;
    if (changes.defaultMaxStock !== undefined) p.defaultMaxStock = changes.defaultMaxStock;
    if (p.defaultMinStock < 0) throw new InvalidDataError('O stock mínimo não pode ser negativo', 'INVALID_MIN_STOCK');
    if (p.defaultMaxStock !== null && p.defaultMaxStock <= p.defaultMinStock) {
      throw new InvalidDataError('O stock máximo tem de ser superior ao mínimo', 'INVALID_MAX_STOCK');
    }
    if (changes.barcodes !== undefined) {
      const codes = changes.barcodes.map((c) => c.trim()).filter(Boolean);
      if (new Set(codes).size !== codes.length) throw new InvalidDataError('Códigos de barras repetidos', 'DUPLICATE_BARCODE');
      p.barcodes = codes;
    }
    if (changes.packagings !== undefined) {
      for (const pk of changes.packagings) {
        if (!pk.name?.trim() || !(pk.factor > 0)) {
          throw new InvalidDataError('Cada embalagem precisa de nome e fator > 0', 'INVALID_PACKAGING');
        }
      }
      p.packagings = changes.packagings.map((pk) => ({ name: pk.name.trim(), factor: pk.factor }));
    }
    p.updatedAt = new Date();
  }

  private assertNoMovements(field: string): void {
    if (this.props.hasMovements) {
      throw new BusinessRuleViolationError(
        `O campo ${field} não pode ser alterado porque o produto já tem movimentos`,
        'PRODUCT_FIELD_LOCKED',
      );
    }
  }

  /** UC-S05 A2 — pode ser desativado mesmo com stock; deixa de entrar em novos documentos. */
  changeStatus(status: RecordStatus): void {
    this.props.status = status;
    this.props.updatedAt = new Date();
  }

  /** Alteração de custo a registar no histórico (consumida pelo repositório ao gravar). */
  takeCostChange(): CostChange | null {
    const change = this.pendingCostChange;
    this.pendingCostChange = null;
    return change;
  }

  get id() { return this.props.id; }
  get organizationId() { return this.props.organizationId; }
  get sku() { return this.props.sku; }
  get name() { return this.props.name; }
  get categoryId() { return this.props.categoryId; }
  get unitOfMeasureId() { return this.props.unitOfMeasureId; }
  get barcodes() { return [...this.props.barcodes]; }
  get status() { return this.props.status; }
  snapshot(): ProductProps { return { ...this.props, barcodes: [...this.props.barcodes], packagings: [...this.props.packagings] }; }
}
