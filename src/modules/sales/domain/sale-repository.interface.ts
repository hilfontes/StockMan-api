import { PaymentMethod, SaleLineAmounts, SaleStatus, SaleTotals } from './sale-policy';

export const SALE_REPOSITORY = Symbol('ISaleRepository');

/** Ponto de stock que vende, com as regras de IVA da sua UN. */
export interface SalePoint {
  id: string;
  code: string;
  name: string;
  active: boolean;
  sellable: boolean;
  address: string | null;
  phone: string | null;
  businessUnitId: string;
  businessUnitCode: string;
  businessUnitName: string;
  businessUnitNif: string | null;
  businessUnitAddress: string | null;
  taxRate: number;
  pricesIncludeTax: boolean;
}

/** Produto pesquisado no ecrã de venda, com o disponível no ponto. */
export interface SaleProduct {
  id: string;
  sku: string;
  name: string;
  unitCode: string;
  active: boolean;
  tracksExpiry: boolean;
  salePrice: number | null;
  costPrice: number;
  vatRate: number | null;
  barcodes: string[];
  /** Físico − reservado − lotes expirados */
  available: number;
}

export interface NewSaleLine extends SaleLineAmounts {
  productId: string;
  productName: string;
  tracksExpiry: boolean;
  quantity: number;
  unitPrice: number;
  discountPct: number;
  taxRate: number;
  unitCost: number;
}

export interface CreateSaleCommand {
  organizationId: string;
  point: SalePoint;
  actorId: string;
  customerName: string;
  customerNif: string | null;
  customerPhone: string | null;
  paymentMethod: PaymentMethod;
  notes: string | null;
  pricesIncludeTax: boolean;
  lines: NewSaleLine[];
  totals: SaleTotals;
  costTotal: number;
}

export interface SaleState {
  id: string;
  organizationId: string;
  stockPointId: string;
  number: string;
  status: SaleStatus;
  total: number;
  fiscalDocumentNumber: string | null;
}

type UserRef = { id: string; name: string } | null;

export interface SaleDetailData {
  sale: SaleState & {
    customerName: string;
    customerNif: string | null;
    customerPhone: string | null;
    paymentMethod: PaymentMethod;
    pricesIncludeTax: boolean;
    netTotal: number;
    discountTotal: number;
    taxTotal: number;
    costTotal: number;
    notes: string | null;
    createdAt: Date;
    cancelledAt: Date | null;
    cancellationReason: string | null;
    users: Record<'createdBy' | 'cancelledBy', UserRef>;
    lines: {
      id: string;
      lineNo: number;
      product: { id: string; sku: string; name: string; unitCode: string };
      quantity: number;
      unitPrice: number;
      discountPct: number;
      taxRate: number;
      discount: number;
      netAmount: number;
      taxAmount: number;
      total: number;
      unitCost: number;
      /** Lotes que saíram (produtos com validade) */
      lots: { lotNumber: string; quantity: number }[];
    }[];
  };
  point: SalePoint;
}

export interface SaleListFilter {
  organizationId: string;
  scopeIds: string[];
  status?: SaleStatus;
  paymentMethod?: PaymentMethod;
  search?: string;
  from?: Date;
  to?: Date;
  page: number;
  pageSize: number;
}

export interface SaleListRow {
  id: string;
  number: string;
  status: SaleStatus;
  createdAt: Date;
  stockPoint: { id: string; code: string; name: string };
  customerName: string;
  customerNif: string | null;
  paymentMethod: PaymentMethod;
  lineCount: number;
  taxTotal: number;
  total: number;
  fiscalDocumentNumber: string | null;
  createdBy: { id: string; name: string };
}

export interface SaleKpis {
  today: { count: number; total: number };
  month: { count: number; total: number; tax: number };
  cancelledThisMonth: number;
}

export interface ISaleRepository {
  points(organizationId: string, ids: string[]): Promise<SalePoint[]>;
  products(input: { organizationId: string; stockPointId: string; search?: string; productIds?: string[] }): Promise<SaleProduct[]>;
  find(organizationId: string, id: string): Promise<SaleState | null>;
  detail(organizationId: string, id: string): Promise<SaleDetailData | null>;
  list(f: SaleListFilter): Promise<{ items: SaleListRow[]; total: number }>;
  kpis(organizationId: string, scopeIds: string[], dayStart: Date, monthStart: Date): Promise<SaleKpis>;
  /** Grava a venda e dá saída do stock numa transação (disponível revalidado; lotes por FEFO). */
  create(cmd: CreateSaleCommand): Promise<{ id: string; number: string }>;
  /** Anula: devolve ao stock exatamente o que saiu (mesmos lotes e custos). */
  cancel(organizationId: string, id: string, actorId: string, reason: string): Promise<void>;
  setFiscalDocument(organizationId: string, id: string, actorId: string, fiscalDocumentNumber: string | null): Promise<void>;
}
