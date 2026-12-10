import {
  PreviousReturnLine,
  ReceivedUnit,
  StockAvailability,
  SupplierReturnReason,
  SupplierReturnResolution,
  SupplierReturnStatus,
  TransferReturnReason,
} from './return-policy';

export const RETURN_REPOSITORY = Symbol('IReturnRepository');

export interface UserRef {
  id: string;
  name: string;
}

export interface ReturnPoint {
  id: string;
  code: string;
  name: string;
  active: boolean;
  address: string | null;
  phone: string | null;
  businessUnitId: string;
  businessUnitCode: string;
  businessUnitName: string;
  businessUnitNif: string | null;
  businessUnitAddress: string | null;
  businessUnitActive: boolean;
  currency: string;
  /** UC-T10 5 — acima deste valor a devolução aguarda aprovação do Admin da UN. */
  returnApprovalLimit: number;
  /** UC-T10 Retorno 3 — retornos "Danificado"/"Enviado por engano" dispensam aprovação. */
  returnAutoApproveTransfers: boolean;
}

export interface ReturnSupplier {
  id: string;
  code: string;
  name: string;
  nif: string;
  address: string | null;
  phone: string | null;
  email: string | null;
  contactName: string | null;
  active: boolean;
}

export interface ReturnProduct {
  id: string;
  sku: string;
  name: string;
  active: boolean;
  tracksExpiry: boolean;
  costPrice: number;
  unitCode: string;
}

export interface ReturnLineData {
  productId: string;
  receiptLineId: string | null;
  lotNumber: string | null;
  expiryDate: Date | null;
  quantity: number;
  unitCost: number;
  notes: string | null;
}

export interface ReturnHeaderData {
  stockPointId: string;
  businessUnitId: string;
  supplierId: string;
  receiptId: string | null;
  reason: SupplierReturnReason;
  notes: string | null;
}

export interface SupplierReturnState extends ReturnHeaderData {
  id: string;
  organizationId: string;
  number: string | null;
  status: SupplierReturnStatus;
  totalValue: number;
  createdById: string;
  printCount: number;
  lines: (ReturnLineData & { id: string; lineNo: number })[];
}

export interface ReceiptSource {
  id: string;
  number: string | null;
  status: string;
  supplierId: string;
  stockPointId: string;
  documentType: string | null;
  documentNumber: string | null;
  receivedDate: Date | null;
  confirmedAt: Date | null;
  lines: { id: string; lineNo: number; productId: string; quantity: number; unitCost: number; lotNumber: string | null; expiryDate: Date | null }[];
}

export interface StockLotInfo {
  lotNumber: string;
  expiryDate: Date;
  quantity: number;
}

export interface StockAtPoint {
  balances: Map<string, StockAvailability>;
  /** Por produto, lotes com quantidade > 0 (ordenados por validade). */
  lots: Map<string, StockLotInfo[]>;
}

export interface SupplierReturnListFilter {
  organizationId: string;
  scopeIds: string[];
  statuses?: readonly SupplierReturnStatus[];
  search?: string;
  supplierId?: string;
  stockPointId?: string;
  reason?: SupplierReturnReason;
  from?: Date;
  to?: Date;
  page: number;
  pageSize: number;
}

export interface SupplierReturnListRow {
  id: string;
  number: string | null;
  status: SupplierReturnStatus;
  reason: SupplierReturnReason;
  resolution: SupplierReturnResolution | null;
  createdById: string;
  businessUnitId: string;
  stockPoint: { id: string; name: string; businessUnitName: string };
  supplier: { id: string; code: string; name: string };
  receipt: { id: string; number: string | null } | null;
  createdBy: UserRef;
  createdAt: Date;
  submittedAt: Date | null;
  shippedAt: Date | null;
  lineCount: number;
  totalQty: number;
  totalValue: number;
}

export interface SupplierReturnKpis {
  drafts: number;
  toApprove: number;
  toShip: number;
  awaitingResolution: number;
  shippedThisMonth: number;
  valueThisMonth: number;
}

export interface SupplierReturnDetailData {
  ret: SupplierReturnState & {
    createdAt: Date;
    submittedAt: Date | null;
    approvedAt: Date | null;
    rejectedAt: Date | null;
    rejectionReason: string | null;
    shippedAt: Date | null;
    cancelledAt: Date | null;
    cancellationReason: string | null;
    resolution: SupplierReturnResolution | null;
    resolutionNote: string | null;
    resolvedAt: Date | null;
    users: Record<'createdBy' | 'approvedBy' | 'rejectedBy' | 'shippedBy' | 'cancelledBy' | 'resolvedBy', UserRef | null>;
  };
  supplier: ReturnSupplier;
  point: ReturnPoint;
  receipt: { id: string; number: string | null; documentType: string | null; documentNumber: string | null; receivedDate: Date | null } | null;
  events: { id: string; action: string; user: UserRef | null; comment: string | null; data: unknown; createdAt: Date }[];
}

export interface SubmitReturnCommand {
  ret: SupplierReturnState;
  point: ReturnPoint;
  actorId: string;
  status: 'PENDING_APPROVAL' | 'APPROVED';
  totalValue: number;
}

// ─── Retorno ao ponto de origem ─────────────────────────────────────────────

export interface TransferSource {
  id: string;
  organizationId: string;
  number: string | null;
  status: string;
  type: string;
  originStockPointId: string;
  destinationStockPointId: string;
  originBusinessUnitId: string;
  destinationBusinessUnitId: string;
  receivedAt: Date | null;
  /** Unidades recebidas por produto/lote (lote recebido quando o produto controla validade). */
  received: (ReceivedUnit & { expiryDate: Date | null; unitCost: number | null })[];
}

export interface PreviousTransferReturn {
  id: string;
  number: string | null;
  status: string;
  returnReason: TransferReturnReason | null;
  lines: PreviousReturnLine[];
}

export interface CreateTransferReturnCommand {
  organizationId: string;
  source: TransferSource;
  /** Ponto que devolve (destino da remessa original). */
  returning: ReturnPoint;
  /** Ponto que recebe o retorno (origem da remessa original). */
  receiving: ReturnPoint;
  actorId: string;
  reason: TransferReturnReason;
  notes: string | null;
  autoApprove: boolean;
  lines: { productId: string; lotNumber: string | null; quantity: number }[];
}

export interface IReturnRepository {
  point(organizationId: string, id: string): Promise<ReturnPoint | null>;
  supplier(organizationId: string, id: string): Promise<ReturnSupplier | null>;
  products(organizationId: string, ids: string[]): Promise<ReturnProduct[]>;
  receipt(organizationId: string, id: string): Promise<ReceiptSource | null>;
  /** Quantidade já devolvida por linha de receção (devoluções não canceladas nem rejeitadas). */
  returnedByReceiptLine(receiptLineIds: string[], excludeReturnId?: string): Promise<Map<string, number>>;
  stockAt(stockPointId: string, productIds: string[]): Promise<StockAtPoint>;

  find(organizationId: string, id: string): Promise<SupplierReturnState | null>;
  detail(organizationId: string, id: string): Promise<SupplierReturnDetailData | null>;
  list(f: SupplierReturnListFilter): Promise<{ items: SupplierReturnListRow[]; total: number }>;
  statusCounts(f: SupplierReturnListFilter): Promise<Partial<Record<SupplierReturnStatus, number>>>;
  kpis(f: SupplierReturnListFilter): Promise<Pick<SupplierReturnKpis, 'awaitingResolution' | 'shippedThisMonth' | 'valueThisMonth'>>;

  create(organizationId: string, actorId: string, header: ReturnHeaderData, lines: ReturnLineData[], totalValue: number): Promise<string>;
  update(organizationId: string, id: string, actorId: string, header: ReturnHeaderData, lines: ReturnLineData[], totalValue: number): Promise<void>;
  submit(cmd: SubmitReturnCommand): Promise<string>;
  approve(organizationId: string, id: string, actorId: string, comment: string | null): Promise<void>;
  reject(organizationId: string, id: string, actorId: string, reason: string): Promise<void>;
  ship(ret: SupplierReturnState, actorId: string): Promise<void>;
  cancel(organizationId: string, id: string, from: SupplierReturnStatus, actorId: string, reason: string): Promise<void>;
  resolve(organizationId: string, id: string, actorId: string, resolution: SupplierReturnResolution, note: string | null): Promise<void>;
  recordPrint(organizationId: string, id: string, actorId: string): Promise<number>;

  transferSource(organizationId: string, id: string): Promise<TransferSource | null>;
  previousTransferReturns(organizationId: string, parentTransferId: string): Promise<PreviousTransferReturn[]>;
  createTransferReturn(cmd: CreateTransferReturnCommand): Promise<{ id: string; number: string; status: 'APPROVED' | 'SUBMITTED' }>;
}
