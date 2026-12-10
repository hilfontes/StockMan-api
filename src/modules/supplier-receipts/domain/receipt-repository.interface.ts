import { ReceiptStatus, SupplierDocumentType } from './receipt-policy';

export const RECEIPT_REPOSITORY = Symbol('ISupplierReceiptRepository');

export interface ReceiptLineData {
  productId: string;
  expectedQty: number | null;
  quantity: number;
  rejectedQty: number;
  unitCost: number;
  lotNumber: string | null;
  expiryDate: Date | null;
  notes: string | null;
}

export interface ReceiptHeaderData {
  stockPointId: string;
  businessUnitId: string;
  supplierId: string;
  documentType: SupplierDocumentType | null;
  documentNumber: string | null;
  documentDate: Date | null;
  expectedDate: Date | null;
  receivedDate: Date | null;
  orderNumber: string | null;
  updateCostPrice: boolean;
  notes: string | null;
}

export interface ReceiptState extends ReceiptHeaderData {
  id: string;
  organizationId: string;
  number: string | null;
  status: ReceiptStatus;
  createdById: string;
  lines: (ReceiptLineData & { id: string; lineNo: number })[];
}

export interface ReceiptPoint {
  id: string;
  name: string;
  active: boolean;
  canReceiveFromSuppliers: boolean;
  businessUnitId: string;
  businessUnitCode: string;
  businessUnitName: string;
  costVarianceAlertPct: number;
  minShelfLifeDays: number;
}

export interface ReceiptProduct {
  id: string;
  sku: string;
  name: string;
  active: boolean;
  tracksExpiry: boolean;
  costPrice: number;
  unitCode: string;
  packagings: { name: string; factor: number }[];
}

export interface ReceiptListFilter {
  organizationId: string;
  scopeIds: string[];
  statuses?: readonly ReceiptStatus[];
  search?: string;
  supplierId?: string;
  stockPointId?: string;
  from?: Date;
  to?: Date;
  page: number;
  pageSize: number;
}

export interface ReceiptListRow {
  id: string;
  number: string | null;
  status: ReceiptStatus;
  createdById: string;
  businessUnitId: string;
  stockPoint: { id: string; name: string; businessUnitName: string };
  supplier: { id: string; code: string; name: string };
  documentType: SupplierDocumentType | null;
  documentNumber: string | null;
  expectedDate: Date | null;
  receivedDate: Date | null;
  confirmedAt: Date | null;
  createdAt: Date;
  lineCount: number;
  totalQty: number;
  totalValue: number;
}

export interface ReceiptDetailData {
  receipt: ReceiptState & {
    createdAt: Date;
    approvalRequestedAt: Date | null;
    confirmedAt: Date | null;
    cancelledAt: Date | null;
    cancellationReason: string | null;
    voidedAt: Date | null;
    voidReason: string | null;
    parentReceipt: { id: string; number: string | null } | null;
    users: Record<'createdBy' | 'confirmedBy' | 'cancelledBy' | 'voidedBy', { id: string; name: string } | null>;
  };
  supplier: { id: string; code: string; name: string; nif: string; status: string };
  point: ReceiptPoint;
  events: { id: string; action: string; user: { id: string; name: string } | null; comment: string | null; data: unknown; createdAt: Date }[];
  children: { id: string; number: string | null; status: ReceiptStatus }[];
}

export interface ConfirmCommand {
  receipt: ReceiptState;
  point: ReceiptPoint;
  actorId: string;
  /** Novo preço de custo por produto (só quando "Atualizar preço de custo" está ativo). */
  costUpdates: { productId: string; oldCost: number; newCost: number }[];
  /** A1.3 — linhas de saldo pendente para nova receção prevista. */
  remainder: { productId: string; expectedQty: number; unitCost: number }[];
}

export interface ISupplierReceiptRepository {
  point(organizationId: string, id: string): Promise<ReceiptPoint | null>;
  supplier(organizationId: string, id: string): Promise<{ id: string; name: string; active: boolean } | null>;
  products(organizationId: string, ids: string[]): Promise<ReceiptProduct[]>;
  find(organizationId: string, id: string): Promise<ReceiptState | null>;
  detail(organizationId: string, id: string): Promise<ReceiptDetailData | null>;
  list(f: ReceiptListFilter): Promise<{ items: ReceiptListRow[]; total: number }>;
  statusCounts(f: ReceiptListFilter): Promise<Partial<Record<ReceiptStatus, number>>>;
  duplicates(organizationId: string, supplierId: string, documentNumber: string, excludeId?: string): Promise<{ id: string; number: string | null; status: ReceiptStatus }[]>;

  create(organizationId: string, actorId: string, status: ReceiptStatus, header: ReceiptHeaderData, lines: ReceiptLineData[]): Promise<string>;
  update(organizationId: string, id: string, actorId: string, from: ReceiptStatus[], status: ReceiptStatus, header: ReceiptHeaderData, lines: ReceiptLineData[]): Promise<void>;
  requestApproval(organizationId: string, id: string, actorId: string, reasons: string[]): Promise<void>;
  confirm(cmd: ConfirmCommand): Promise<{ number: string; remainderId: string | null }>;
  cancel(organizationId: string, id: string, from: ReceiptStatus, actorId: string, reason: string): Promise<void>;
  void(receipt: ReceiptState, actorId: string, reason: string): Promise<void>;
}
