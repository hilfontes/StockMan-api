import { InventoryConflict } from './inventory.errors';
import { InventoryStatus, InventoryType, LotStock, UncountedPolicy } from './inventory-policy';

export const INVENTORY_REPOSITORY = Symbol('IInventoryRepository');

export interface UserRef {
  id: string;
  name: string;
}

export interface InventoryPoint {
  id: string;
  code: string;
  name: string;
  active: boolean;
  businessUnitId: string;
  businessUnitCode: string;
  businessUnitName: string;
  currency: string;
  approvalLimit: number;
  tolerancePct: number;
}

export interface InventoryProduct {
  id: string;
  sku: string;
  name: string;
  active: boolean;
  tracksExpiry: boolean;
  costPrice: number;
  unitCode: string;
  categoryName: string;
  barcodes: string[];
}

export interface InventoryLineState {
  id: string;
  lineNo: number;
  productId: string;
  lotNumber: string | null;
  expiryDate: Date | null;
  systemQty: number | null;
  countedQty: number | null;
  countedById: string | null;
  countedAt: Date | null;
  recount: boolean;
  recountNo: number;
  unexpected: boolean;
  unitCost: number | null;
  reason: string | null;
  adjustedQty: number | null;
}

export interface InventoryHeaderData {
  stockPointId: string;
  businessUnitId: string;
  type: InventoryType;
  description: string | null;
  plannedDate: Date | null;
  blindCount: boolean;
  blockMovements: boolean;
  categoryIds: string[];
  cyclicCount: number | null;
}

export interface InventoryState extends InventoryHeaderData {
  id: string;
  organizationId: string;
  number: string | null;
  status: InventoryStatus;
  uncountedPolicy: UncountedPolicy | null;
  createdById: string;
  counterIds: string[];
  lines: InventoryLineState[];
}

export interface InventoryDetailData {
  inventory: InventoryState & {
    approvalComment: string | null;
    cancellationReason: string | null;
    differenceValue: number | null;
    createdAt: Date;
    startedAt: Date | null;
    countClosedAt: Date | null;
    approvalRequestedAt: Date | null;
    approvedAt: Date | null;
    regularizedAt: Date | null;
    cancelledAt: Date | null;
    users: Record<
      'createdBy' | 'startedBy' | 'countClosedBy' | 'approvalRequestedBy' | 'approvedBy' | 'regularizedBy' | 'cancelledBy',
      UserRef | null
    >;
  };
  point: InventoryPoint;
  counters: UserRef[];
  categories: { id: string; name: string }[];
  /** Nomes de quem contou as linhas. */
  lineUsers: Record<string, UserRef>;
  events: { id: string; action: string; user: UserRef | null; comment: string | null; data: unknown; createdAt: Date }[];
}

export interface InventoryListFilter {
  organizationId: string;
  scopeIds: string[];
  statuses?: readonly InventoryStatus[];
  type?: InventoryType;
  search?: string;
  from?: Date;
  to?: Date;
  page: number;
  pageSize: number;
}

export interface InventoryListRow {
  id: string;
  number: string | null;
  status: InventoryStatus;
  type: InventoryType;
  description: string | null;
  plannedDate: Date | null;
  createdAt: Date;
  regularizedAt: Date | null;
  businessUnitId: string;
  blindCount: boolean;
  blockMovements: boolean;
  stockPoint: { id: string; code: string; name: string; businessUnitName: string };
  lineCount: number;
  countedCount: number;
  differenceValue: number | null;
}

export interface InventoryKpis {
  open: number;
  counting: number;
  pendingApproval: number;
  regularizedThisMonth: number;
}

export interface CreateInventoryCommand {
  organizationId: string;
  actorId: string;
  point: InventoryPoint;
  header: InventoryHeaderData;
  counterIds: string[];
  lines: { productId: string; lotNumber: string | null; expiryDate: Date | null }[];
}

export interface AddLineCommand {
  inventory: InventoryState;
  actorId: string;
  product: InventoryProduct;
  lotNumber: string | null;
  expiryDate: Date | null;
  countedQty: number | null;
  /** Passo 8 — durante uma recontagem a linha nova fica também em recontagem (editável). */
  recount: boolean;
}

export interface RegularizeCommand {
  inventory: InventoryState;
  actorId: string;
  /** Linhas com o motivo final (já validadas). */
  reasons: Map<string, string>;
  /** Valor absoluto total das diferenças. */
  differenceValue: number;
  /** Estado de partida: REVIEW (direto) ou PENDING_APPROVAL (aprovação — A2). */
  from: 'REVIEW' | 'PENDING_APPROVAL';
}

export interface IInventoryRepository {
  point(organizationId: string, id: string): Promise<InventoryPoint | null>;
  products(organizationId: string, ids: string[]): Promise<InventoryProduct[]>;
  /** Categorias indicadas mais todas as subcategorias (só da Organização). */
  categoryTree(organizationId: string, ids: string[]): Promise<string[]>;
  /** Produtos ativos com linha de saldo no ponto (opcionalmente limitados por categorias). */
  pointProductIds(organizationId: string, stockPointId: string, categoryIds?: string[]): Promise<string[]>;
  /** Cíclico — N produtos há mais tempo sem contagem e, de seguida, com movimento mais recente. */
  cyclicProductIds(organizationId: string, stockPointId: string, count: number, excludeProductIds: string[]): Promise<string[]>;
  stockAt(organizationId: string, stockPointId: string, productIds: string[]): Promise<{ balances: Map<string, number>; lots: LotStock[] }>;
  /** Regra 1 — produtos já incluídos noutro inventário aberto do mesmo ponto. */
  openConflicts(organizationId: string, stockPointId: string, productIds: string[], excludeInventoryId?: string): Promise<InventoryConflict[]>;
  eligibleCounters(organizationId: string, point: InventoryPoint): Promise<(UserRef & { role: string; email: string })[]>;

  find(organizationId: string, id: string): Promise<InventoryState | null>;
  detail(organizationId: string, id: string): Promise<InventoryDetailData | null>;
  list(f: InventoryListFilter): Promise<{ items: InventoryListRow[]; total: number }>;
  statusCounts(f: InventoryListFilter): Promise<Partial<Record<InventoryStatus, number>>>;
  kpis(organizationId: string, scopeIds: string[], monthStart: Date): Promise<InventoryKpis>;

  create(cmd: CreateInventoryCommand): Promise<{ id: string; number: string }>;
  update(id: string, cmd: CreateInventoryCommand): Promise<void>;
  start(inventory: InventoryState, actorId: string): Promise<void>;
  saveCounts(inventory: InventoryState, actorId: string, counts: { lineId: string; countedQty: number | null }[]): Promise<void>;
  addLine(cmd: AddLineCommand): Promise<string>;
  /** A1 — `fills` são as linhas não contadas com a quantidade a considerar. */
  closeCount(inventory: InventoryState, actorId: string, policy: UncountedPolicy, fills: { lineId: string; countedQty: number }[], differenceValue: number): Promise<void>;
  requestRecount(inventory: InventoryState, actorId: string, lineIds: string[]): Promise<void>;
  requestApproval(inventory: InventoryState, actorId: string, reasons: Map<string, string>, differenceValue: number): Promise<void>;
  returnToReview(inventory: InventoryState, actorId: string, comment: string): Promise<void>;
  regularize(cmd: RegularizeCommand): Promise<{ movements: number }>;
  cancel(inventory: InventoryState, actorId: string, reason: string): Promise<void>;
}
