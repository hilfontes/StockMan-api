import { StockVisibilitySettings } from '@/shared/domain/stock-visibility';
import { FulfilmentPlan, RequisitionFacts, RequisitionLineQty, RequisitionStatus, RequisitionTab } from './requisition-policy';

export const REQUISITION_REPOSITORY = Symbol('IRequisitionRepository');

export type Priority = 'NORMAL' | 'URGENT';

export interface PointInfo extends StockVisibilitySettings {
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
}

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

export interface ProductInfo {
  id: string;
  sku: string;
  name: string;
  active: boolean;
  costPrice: number;
}

export interface StockSnapshot {
  quantity: number;
  reserved: number;
  minStock: number;
  maxStock: number | null;
}

export interface RequisitionLineState extends RequisitionLineQty {
  lineNo: number;
  notes: string | null;
}

export interface RequisitionState extends RequisitionFacts {
  id: string;
  organizationId: string;
  priority: Priority;
  neededBy: Date | null;
  justification: string | null;
  requestingBusinessUnitId: string;
  supplyingBusinessUnitId: string;
  lines: RequisitionLineState[];
}

// ─── Leitura ─────────────────────────────────────────────────────────────────

/** Condição dos indicadores (também usada pelo contador do menu). */
export type RequisitionKpi = 'TO_FULFIL' | 'AWAITING' | 'DRAFTS' | 'URGENT';

export interface RequisitionListFilter {
  organizationId: string;
  /** Pontos do contexto (já intersetados com o acesso do utilizador). */
  scopeIds: string[];
  tab: RequisitionTab;
  status?: RequisitionStatus;
  kpi?: RequisitionKpi;
  priority?: Priority;
  requestingStockPointId?: string;
  supplyingStockPointId?: string;
  search?: string;
  page: number;
  pageSize: number;
}

export interface RequisitionListRow {
  facts: RequisitionFacts;
  id: string;
  number: string | null;
  status: RequisitionStatus;
  priority: Priority;
  balanceOpen: boolean;
  createdAt: Date;
  submittedAt: Date | null;
  neededBy: Date | null;
  requesting: PointRef;
  supplying: PointRef;
  createdBy: UserRef | null;
  lineCount: number;
  requestedQty: number;
  fulfilledQty: number;
  closedQty: number;
  transferCount: number;
}

export interface RequisitionDetailData {
  header: RequisitionState & {
    createdAt: Date;
    submittedAt: Date | null;
    analysisAt: Date | null;
    refusedAt: Date | null;
    refusalReason: string | null;
    cancelledAt: Date | null;
    cancellationReason: string | null;
    closedAt: Date | null;
    users: Record<'createdBy' | 'analysisBy' | 'refusedBy' | 'cancelledBy', UserRef | null>;
  };
  requesting: PointInfo;
  supplying: PointInfo;
  lines: (RequisitionLineState & {
    product: { id: string; sku: string; name: string; unitCode: string; categoryName: string; costPrice: number; packagings: { name: string; factor: number }[] };
  })[];
  transfers: { id: string; number: string | null; status: string; type: string; createdAt: Date; shippedAt: Date | null; receivedAt: Date | null; totalQty: number }[];
  parent: { id: string; number: string | null } | null;
  children: { id: string; number: string | null; status: RequisitionStatus; supplyingName: string }[];
  events: { id: string; action: string; user: UserRef | null; comment: string | null; data: unknown; createdAt: Date }[];
}

export interface CatalogCandidate {
  id: string;
  sku: string;
  name: string;
  unitCode: string;
  barcodes: string[];
  packagings: { name: string; factor: number }[];
}

// ─── Comandos (transacionais) ────────────────────────────────────────────────

export interface DraftInput {
  id?: string;
  organizationId: string;
  actorId: string;
  requesting: PointInfo;
  supplying: PointInfo;
  priority: Priority;
  neededBy: Date | null;
  justification: string | null;
  parentRequisitionId?: string | null;
  lines: { productId: string; quantity: number; notes: string | null }[];
}

export interface FulfilCommand {
  state: RequisitionState;
  actorId: string;
  requesting: PointInfo;
  supplying: PointInfo;
  plan: FulfilmentPlan;
  /** Custo unitário por produto (preço de custo atual). */
  unitCosts: Map<string, number>;
  comment: string | null;
}

export interface RedirectCommand {
  state: RequisitionState;
  actorId: string;
  requesting: PointInfo;
  newSupplying: PointInfo;
  comment: string | null;
}

export interface IRequisitionRepository {
  points(organizationId: string, ids?: string[]): Promise<PointInfo[]>;
  products(organizationId: string, ids: string[]): Promise<ProductInfo[]>;
  catalogCandidates(organizationId: string, input: { search?: string; productIds?: string[] }): Promise<CatalogCandidate[]>;
  stockSnapshots(stockPointId: string, productIds: string[]): Promise<Map<string, StockSnapshot>>;
  findState(organizationId: string, id: string): Promise<RequisitionState | null>;
  getDetail(organizationId: string, id: string): Promise<RequisitionDetailData | null>;
  list(filter: RequisitionListFilter): Promise<{ items: RequisitionListRow[]; total: number }>;
  statusCounts(filter: RequisitionListFilter): Promise<Partial<Record<RequisitionStatus, number>>>;
  count(filter: Omit<RequisitionListFilter, 'page' | 'pageSize'>): Promise<number>;

  saveDraft(input: DraftInput): Promise<string>;
  deleteDraft(organizationId: string, id: string): Promise<void>;
  submit(organizationId: string, id: string, actorId: string, requesting: PointInfo): Promise<string>;
  startAnalysis(organizationId: string, id: string, actorId: string): Promise<void>;
  fulfil(cmd: FulfilCommand): Promise<{ transferId: string; transferNumber: string }>;
  refuse(organizationId: string, id: string, actorId: string, reason: string): Promise<void>;
  cancel(organizationId: string, id: string, actorId: string, reason: string): Promise<void>;
  closeBalance(state: RequisitionState, actorId: string, comment: string | null): Promise<void>;
  redirect(cmd: RedirectCommand): Promise<{ id: string; number: string }>;
}
