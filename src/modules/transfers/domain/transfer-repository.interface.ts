import { DiscrepancyResolution, DiscrepancyType, LotAllocation, LotStock } from './transfer-stock-rules';
import { TransferFacts, TransferStatus, TransferTab, TransferType } from './transfer-policy';

export const TRANSFER_REPOSITORY = Symbol('ITransferRepository');

export interface PointInfo {
  id: string;
  code: string;
  name: string;
  active: boolean;
  canSendTransfers: boolean;
  canReceiveTransfers: boolean;
  businessUnitId: string;
  businessUnitCode: string;
  businessUnitName: string;
  businessUnitActive: boolean;
  requiresInternalTransferApproval: boolean;
  allowSelfApproval: boolean;
  blindReceiving: boolean;
  transitAlertDays: number;
}

export interface ProductInfo {
  id: string;
  sku: string;
  name: string;
  active: boolean;
  tracksExpiry: boolean;
  costPrice: number;
}

export interface TransferLineState {
  id: string;
  lineNo: number;
  productId: string;
  lotNumber: string | null;
  requestedQty: number;
  approvedQty: number | null;
  shippedQty: number | null;
  receivedQty: number | null;
  damagedQty: number | null;
  unitCost: number | null;
  unexpected: boolean;
  lots: { lotNumber: string; expiryDate: Date; shippedQty: number }[];
}

export interface TransferHeader extends TransferFacts {
  id: string;
  organizationId: string;
  type: TransferType;
  priority: 'NORMAL' | 'URGENT';
  approvedById: string | null;
  requiresDestinationApproval: boolean;
  shippedAt: Date | null;
  expectedArrivalDate: Date | null;
  lines: TransferLineState[];
}

export interface DiscrepancyState {
  id: string;
  transferId: string;
  lineId: string;
  productId: string;
  lotNumber: string | null;
  expiryDate: Date | null;
  type: DiscrepancyType;
  quantity: number;
  status: 'OPEN' | 'DISPUTED' | 'RESOLVED';
  unitCost: number;
}

// ─── Leitura ─────────────────────────────────────────────────────────────────

export interface TransferListFilter {
  organizationId: string;
  /** Pontos do contexto (já intersetados com o acesso do utilizador). */
  scopeIds: string[];
  direction: 'ALL' | 'SENT' | 'RECEIVED';
  statuses?: readonly TransferStatus[];
  /** Restrições extra do cartão de indicador selecionado. */
  kpiWhere?: KpiCondition;
  search?: string;
  from?: Date;
  to?: Date;
  originStockPointId?: string;
  destinationStockPointId?: string;
  destinationBusinessUnitId?: string;
  type?: TransferType;
  createdById?: string;
  page: number;
  pageSize: number;
}

export type KpiCondition =
  | { kind: 'TO_APPROVE'; excludeCreatorId: string }
  | { kind: 'TO_SHIP' }
  | { kind: 'IN_TRANSIT' }
  | { kind: 'TO_RECEIVE' }
  | { kind: 'DISCREPANCIES' }
  | { kind: 'IDS'; ids: string[] };

export interface PointRef {
  id: string;
  code: string;
  name: string;
  businessUnitId: string;
  businessUnitCode: string;
  businessUnitName: string;
}

export interface UserRef {
  id: string;
  name: string;
}

export interface TransferListRow {
  facts: TransferFacts;
  id: string;
  number: string | null;
  status: TransferStatus;
  type: TransferType;
  priority: 'NORMAL' | 'URGENT';
  createdAt: Date;
  submittedAt: Date | null;
  shippedAt: Date | null;
  expectedArrivalDate: Date | null;
  origin: PointRef;
  destination: PointRef;
  createdBy: UserRef | null;
  lineCount: number;
  totalQty: number;
  totalValue: number;
  transitAlertDays: number;
}

export interface ShippedSummary {
  id: string;
  originStockPointId: string;
  destinationStockPointId: string;
  shippedAt: Date | null;
  expectedArrivalDate: Date | null;
  transitAlertDays: number;
}

export interface TransferDetailLine extends TransferLineState {
  product: {
    id: string;
    sku: string;
    name: string;
    categoryName: string;
    unitCode: string;
    tracksExpiry: boolean;
    costPrice: number;
    packagings: { name: string; factor: number }[];
  };
  notes: string | null;
  approvalNote: string | null;
  shipNote: string | null;
  receiveNote: string | null;
  lots: { lotNumber: string; expiryDate: Date; shippedQty: number; receivedQty: number | null; damagedQty: number | null }[];
}

export interface TransferDetailData {
  header: TransferHeader & {
    number: string | null;
    createdAt: Date;
    submittedAt: Date | null;
    approvedAt: Date | null;
    destinationApprovedAt: Date | null;
    receivedAt: Date | null;
    closedAt: Date | null;
    rejectedAt: Date | null;
    cancelledAt: Date | null;
    expectedShipDate: Date | null;
    notes: string | null;
    rejectionReason: string | null;
    cancellationReason: string | null;
    volumes: number | null;
    transportMode: string | null;
    carrierName: string | null;
    vehiclePlate: string | null;
    driverName: string | null;
    receivedVolumes: number | null;
    receivingDraft: unknown;
    guidePrintCount: number;
    users: Record<'createdBy' | 'approvedBy' | 'destinationApprovedBy' | 'shippedBy' | 'receivedBy' | 'rejectedBy' | 'cancelledBy', UserRef | null>;
  };
  origin: PointInfo & { address: string | null; phone: string | null; businessUnitNif: string | null; businessUnitAddress: string | null };
  destination: PointInfo & { address: string | null; phone: string | null; businessUnitNif: string | null; businessUnitAddress: string | null };
  lines: TransferDetailLine[];
  discrepancies: (DiscrepancyState & {
    product: { sku: string; name: string };
    resolution: DiscrepancyResolution | null;
    responsible: string | null;
    comment: string | null;
    disputeReason: string | null;
    resolvedBy: UserRef | null;
    resolvedAt: Date | null;
    createdAt: Date;
    followUpTransfer: { id: string; number: string | null } | null;
  })[];
  events: { id: string; action: string; user: UserRef | null; comment: string | null; data: unknown; createdAt: Date }[];
  parent: { id: string; number: string | null } | null;
  /** UC-T09 — requisição atendida por esta remessa. */
  requisition: { id: string; number: string | null } | null;
  /** UC-T10 — motivo do retorno ao ponto de origem (remessas do tipo RETURN). */
  returnReason: 'DAMAGED' | 'WRONG_SHIPMENT' | 'REFUSED' | 'OTHER' | null;
  followUps: { id: string; number: string | null; type: TransferType; status: TransferStatus }[];
}

export interface StockSnapshot {
  quantity: number;
  reserved: number;
  minStock: number;
  maxStock: number | null;
}

export interface ProductCandidate {
  id: string;
  sku: string;
  name: string;
  unitCode: string;
  tracksExpiry: boolean;
  costPrice: number;
  barcodes: string[];
  packagings: { name: string; factor: number }[];
  origin: StockSnapshot;
  /** UC-S11 Validades 3 — quantidade da origem em lotes expirados (não pode ser enviada). */
  originExpired: number;
  destination: StockSnapshot | null;
}

// ─── Comandos (transacionais) ────────────────────────────────────────────────

export interface DraftInput {
  id?: string;
  organizationId: string;
  actorId: string;
  origin: PointInfo;
  destination: PointInfo;
  type: TransferType;
  priority: 'NORMAL' | 'URGENT';
  expectedShipDate: Date | null;
  expectedArrivalDate: Date | null;
  notes: string | null;
  lines: { productId: string; quantity: number; lotNumber: string | null; notes: string | null }[];
}

export interface SubmitCommand {
  id: string;
  organizationId: string;
  actorId: string;
  origin: PointInfo;
  autoApprove: boolean;
  requiresDestinationApproval: boolean;
}

export interface ApproveCommand {
  id: string;
  organizationId: string;
  actorId: string;
  originStockPointId: string;
  nextStatus: 'APPROVED' | 'AWAITING_DESTINATION';
  lines: { lineId: string; productId: string; approvedQty: number; note: string | null }[];
  comment: string | null;
}

export interface ShipCommand {
  header: TransferHeader;
  actorId: string;
  number: string;
  origin: PointInfo;
  lines: {
    lineId: string;
    productId: string;
    approvedQty: number;
    shippedQty: number;
    unitCost: number;
    reason: string | null;
    lots: LotAllocation[];
  }[];
  remainder: 'CANCEL' | 'NEW_TRANSFER';
  transport: {
    volumes: number | null;
    transportMode: 'OWN_VEHICLE' | 'CARRIER' | 'HAND_DELIVERY' | null;
    carrierName: string | null;
    vehiclePlate: string | null;
    driverName: string | null;
    shippedAt: Date;
  };
}

export interface ReceivePlanRow {
  lineId: string;
  productId: string;
  lot: { lotNumber: string; expiryDate: Date } | null;
  received: number;
  damaged: number;
  entered: number;
  unitCost: number;
  notes: string | null;
  discrepancies: { type: DiscrepancyType; quantity: number }[];
}

export interface ReceiveCommand {
  header: TransferHeader;
  number: string;
  actorId: string;
  receivedVolumes: number | null;
  rows: ReceivePlanRow[];
  unexpected: (Omit<ReceivePlanRow, 'lineId'> & { lineNo: number })[];
}

export interface RefuseCommand {
  header: TransferHeader;
  number: string;
  actorId: string;
  reason: string;
  destination: PointInfo;
}

export interface ResolveCommand {
  header: TransferHeader;
  number: string;
  origin: PointInfo;
  destination: PointInfo;
  discrepancy: DiscrepancyState;
  resolution: DiscrepancyResolution;
  comment: string;
  responsible: string | null;
  actorId: string;
  effects: {
    originIn: boolean;
    originOut: boolean;
    destinationIn: boolean;
    complementaryTransfer: boolean;
    returnTransfer: boolean;
  };
}

export interface ITransferRepository {
  points(organizationId: string, ids?: string[]): Promise<PointInfo[]>;
  products(organizationId: string, ids: string[]): Promise<ProductInfo[]>;
  findHeader(organizationId: string, id: string): Promise<TransferHeader | null>;
  getDetail(organizationId: string, id: string): Promise<TransferDetailData | null>;
  list(filter: TransferListFilter): Promise<{ items: TransferListRow[]; total: number }>;
  statusCounts(filter: TransferListFilter): Promise<Partial<Record<TransferStatus, number>>>;
  count(filter: TransferListFilter): Promise<number>;
  shippedInScope(organizationId: string, scopeIds: string[]): Promise<ShippedSummary[]>;
  productCandidates(input: {
    organizationId: string;
    originStockPointId: string;
    destinationStockPointId?: string;
    search?: string;
    productIds?: string[];
  }): Promise<ProductCandidate[]>;
  stockSnapshots(stockPointId: string, productIds: string[]): Promise<Map<string, StockSnapshot>>;
  originLots(stockPointId: string, productIds: string[]): Promise<Map<string, LotStock[]>>;
  findDiscrepancy(organizationId: string, id: string): Promise<DiscrepancyState | null>;

  saveDraft(input: DraftInput): Promise<string>;
  deleteDraft(organizationId: string, id: string, actorId: string): Promise<void>;
  submit(cmd: SubmitCommand): Promise<TransferStatus>;
  withdraw(organizationId: string, id: string, actorId: string): Promise<void>;
  approve(cmd: ApproveCommand): Promise<void>;
  reject(organizationId: string, id: string, actorId: string, reason: string): Promise<void>;
  accept(organizationId: string, id: string, actorId: string): Promise<void>;
  decline(header: TransferHeader, actorId: string, reason: string): Promise<void>;
  cancel(header: TransferHeader, actorId: string, reason: string): Promise<void>;
  ship(cmd: ShipCommand): Promise<{ remainderTransferId: string | null }>;
  saveReceivingDraft(organizationId: string, id: string, actorId: string, draft: unknown): Promise<void>;
  receive(cmd: ReceiveCommand): Promise<TransferStatus>;
  refuse(cmd: RefuseCommand): Promise<{ returnTransferId: string }>;
  resolveDiscrepancy(cmd: ResolveCommand): Promise<{ followUpTransferId: string | null; transferClosed: boolean }>;
  disputeDiscrepancy(organizationId: string, discrepancy: DiscrepancyState, actorId: string, reason: string): Promise<void>;
  recordGuidePrint(organizationId: string, id: string, actorId: string): Promise<number>;
}
