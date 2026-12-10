import { AdjustmentDirection, AdjustmentReason, AdjustmentStatus } from './adjustment-policy';

export const ADJUSTMENT_REPOSITORY = Symbol('IAdjustmentRepository');

export interface AdjustmentLineData {
  productId: string;
  lotNumber: string | null;
  expiryDate: Date | null;
  quantity: number;
  unitCost: number;
  notes: string | null;
}

export interface AdjustmentHeaderData {
  stockPointId: string;
  businessUnitId: string;
  direction: AdjustmentDirection;
  reason: AdjustmentReason;
  reasonDescription: string | null;
  notes: string | null;
}

export interface AdjustmentState extends AdjustmentHeaderData {
  id: string;
  organizationId: string;
  number: string | null;
  status: AdjustmentStatus;
  createdById: string;
  totalValue: number;
  autoApproved: boolean;
  lines: (AdjustmentLineData & { id: string; lineNo: number })[];
}

export interface AdjustmentPoint {
  id: string;
  code: string;
  name: string;
  active: boolean;
  businessUnitId: string;
  businessUnitCode: string;
  businessUnitName: string;
  /** UC-S09 6 — limite de auto-aprovação da UN. */
  autoApproveLimit: number;
}

export interface AdjustmentProduct {
  id: string;
  sku: string;
  name: string;
  active: boolean;
  tracksExpiry: boolean;
  costPrice: number;
  unitCode: string;
}

export interface PointLot {
  id: string;
  stockPointId: string;
  productId: string;
  lotNumber: string;
  expiryDate: Date;
  quantity: number;
}

export interface StockSnapshot {
  quantity: number;
  reserved: number;
}

/** Produto pesquisado no editor, com stock e lotes no ponto (UC-S09 3–4). */
export interface ProductCandidate extends AdjustmentProduct {
  barcodes: string[];
  packagings: { name: string; factor: number }[];
  stock: StockSnapshot;
  lots: PointLot[];
}

export interface AdjustmentListFilter {
  organizationId: string;
  scopeIds: string[];
  statuses?: readonly AdjustmentStatus[];
  search?: string;
  direction?: AdjustmentDirection;
  reason?: AdjustmentReason;
  from?: Date;
  to?: Date;
  page: number;
  pageSize: number;
}

export interface AdjustmentListRow {
  id: string;
  number: string | null;
  status: AdjustmentStatus;
  direction: AdjustmentDirection;
  reason: AdjustmentReason;
  reasonDescription: string | null;
  businessUnitId: string;
  createdById: string;
  stockPoint: { id: string; code: string; name: string; businessUnitName: string };
  createdBy: { id: string; name: string };
  lineCount: number;
  totalQty: number;
  totalValue: number;
  autoApproved: boolean;
  createdAt: Date;
  submittedAt: Date | null;
  approvedAt: Date | null;
  rejectedAt: Date | null;
}

export interface AdjustmentKpis {
  pending: { count: number; value: number };
  approvedThisMonth: { count: number; value: number };
  rejectedThisMonth: number;
}

type UserRef = { id: string; name: string } | null;

export interface AdjustmentDetailData {
  adjustment: AdjustmentState & {
    createdAt: Date;
    submittedAt: Date | null;
    approvedAt: Date | null;
    rejectedAt: Date | null;
    rejectionReason: string | null;
    cancelledAt: Date | null;
    users: Record<'createdBy' | 'approvedBy' | 'rejectedBy' | 'cancelledBy', UserRef>;
  };
  point: AdjustmentPoint;
  events: { id: string; action: string; user: UserRef; comment: string | null; data: unknown; createdAt: Date }[];
  movements: {
    id: string;
    productId: string;
    lotNumber: string | null;
    direction: AdjustmentDirection;
    quantity: number;
    balanceAfter: number;
    createdAt: Date;
  }[];
}

export interface SubmitCommand {
  adjustment: AdjustmentState;
  point: AdjustmentPoint;
  actorId: string;
  /** Custos unitários atualizados (preço de custo atual) por linha. */
  unitCosts: { lineId: string; unitCost: number }[];
  totalValue: number;
  autoApprove: boolean;
}

export interface IAdjustmentRepository {
  points(organizationId: string, ids?: string[]): Promise<AdjustmentPoint[]>;
  products(organizationId: string, ids: string[]): Promise<AdjustmentProduct[]>;
  productCandidates(input: { organizationId: string; stockPointId: string; search?: string; productIds?: string[] }): Promise<ProductCandidate[]>;
  lotsByIds(organizationId: string, ids: string[]): Promise<PointLot[]>;
  /** Lotes do ponto (incluindo os vazios, para validar entradas em lotes existentes). */
  pointLots(stockPointId: string, productIds: string[]): Promise<PointLot[]>;
  stock(stockPointId: string, productIds: string[]): Promise<Map<string, StockSnapshot>>;

  find(organizationId: string, id: string): Promise<AdjustmentState | null>;
  detail(organizationId: string, id: string): Promise<AdjustmentDetailData | null>;
  list(f: AdjustmentListFilter): Promise<{ items: AdjustmentListRow[]; total: number }>;
  statusCounts(f: AdjustmentListFilter): Promise<Partial<Record<AdjustmentStatus, number>>>;
  kpis(organizationId: string, scopeIds: string[], monthStart: Date): Promise<AdjustmentKpis>;

  create(organizationId: string, actorId: string, header: AdjustmentHeaderData, lines: AdjustmentLineData[], totalValue: number): Promise<string>;
  update(organizationId: string, id: string, actorId: string, header: AdjustmentHeaderData, lines: AdjustmentLineData[], totalValue: number): Promise<void>;
  deleteDraft(organizationId: string, id: string): Promise<void>;
  submit(cmd: SubmitCommand): Promise<{ number: string; status: AdjustmentStatus }>;
  approve(adjustment: AdjustmentState, actorId: string): Promise<void>;
  reject(organizationId: string, id: string, actorId: string, reason: string): Promise<void>;
  cancel(organizationId: string, id: string, from: AdjustmentStatus, actorId: string, reason: string): Promise<void>;
}
