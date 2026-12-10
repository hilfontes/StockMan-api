import { StockStatus, StockTab } from './stock-status';

export const STOCK_QUERY_REPOSITORY = Symbol('IStockQueryRepository');

export type StockGrain = 'product' | 'point';

export const STOCK_SORT_FIELDS = ['name', 'sku', 'category', 'incoming', 'quantity', 'status', 'price', 'value', 'daysLeft', 'lastMovement'] as const;
export type StockSortField = (typeof STOCK_SORT_FIELDS)[number];

export interface StockQueryFilter {
  organizationId: string;
  stockPointIds: string[];
  /** product = agregado dos pontos (UC-S06); point = produto × ponto (UC-S07). */
  grain: StockGrain;
  search?: string;
  categoryIds?: string[];
  supplierId?: string;
  tracksExpiry?: boolean;
  productStatus?: 'ACTIVE' | 'INACTIVE';
  lastMovementFrom?: Date;
  lastMovementTo?: Date;
  minValue?: number;
  maxValue?: number;
  tab?: StockTab;
  sort?: StockSortField;
  order?: 'asc' | 'desc';
  page: number;
  pageSize: number;
}

export interface StockRow {
  productId: string;
  sku: string;
  name: string;
  categoryId: string;
  categoryName: string;
  unitCode: string;
  /** Apenas no grão "point". */
  stockPointId: string | null;
  stockPointName: string | null;
  businessUnitName: string | null;
  /** Nº de pontos com saldo (grão "product"). */
  pointCount: number;
  quantity: number;
  reserved: number;
  available: number;
  incoming: number;
  nextArrival: Date | null;
  minStock: number;
  maxStock: number | null;
  costPrice: number;
  value: number;
  dailyConsumption: number;
  daysLeft: number | null;
  nextExpiry: Date | null;
  lastMovementAt: Date | null;
  status: StockStatus;
  productActive: boolean;
}

export interface StockCounts {
  all: number;
  ok: number;
  watch: number;
  low: number;
  out: number;
  excess: number;
  expiring: number;
  totalValue: number;
}

export interface PendingTransferCounts {
  toApprove: number;
  toShip: number;
  inTransit: number;
  toReceive: number;
}

export interface PointValueRow {
  stockPointId: string;
  stockPointName: string;
  businessUnitName: string;
  value: number;
}

export interface ProductPointStockRow {
  stockPointId: string;
  stockPointName: string;
  businessUnitId: string;
  businessUnitName: string;
  quantity: number;
  reserved: number;
  available: number;
  incoming: number;
  minStock: number;
  maxStock: number | null;
  minStockOverride: number | null;
  maxStockOverride: number | null;
  daysLeft: number | null;
  status: StockStatus;
}

export interface LotRow {
  stockPointId: string;
  lotNumber: string;
  expiryDate: Date;
  quantity: number;
}

export interface MovementRow {
  id: string;
  createdAt: Date;
  stockPointId: string;
  type: string;
  direction: 'IN' | 'OUT';
  quantity: number;
  balanceAfter: number;
  documentType: string;
  documentId: string;
  documentNumber: string;
}

/** UC-S10 — filtros da consulta de movimentos. */
export interface MovementFilter {
  organizationId: string;
  stockPointIds: string[];
  from: Date;
  to: Date;
  productId?: string;
  categoryIds?: string[];
  types?: string[];
  direction?: 'IN' | 'OUT';
  document?: string;
  userId?: string;
  order: 'asc' | 'desc';
  page: number;
  pageSize: number;
}

export interface MovementLedgerRow {
  id: string;
  createdAt: Date;
  stockPointId: string;
  stockPointName: string;
  businessUnitName: string;
  productId: string;
  sku: string;
  productName: string;
  unitCode: string;
  lotNumber: string | null;
  expiryDate: Date | null;
  type: string;
  direction: 'IN' | 'OUT';
  quantity: number;
  balanceAfter: number;
  unitCost: number;
  value: number;
  documentType: string;
  documentId: string;
  documentNumber: string;
  userId: string;
  userName: string | null;
  notes: string | null;
}

export interface KardexSummary {
  openingBalance: number;
  totalIn: number;
  totalOut: number;
  closingBalance: number;
  currentBalance: number;
}

export interface StockParameterInput {
  stockPointId: string;
  productId: string;
  minStock: number | null;
  maxStock: number | null;
}

export interface IStockQueryRepository {
  list(filter: StockQueryFilter): Promise<{ items: StockRow[]; total: number }>;
  /** Contadores por estado com os filtros aplicados (ignora o separador). */
  counts(filter: Omit<StockQueryFilter, 'tab' | 'sort' | 'order' | 'page' | 'pageSize'>): Promise<StockCounts>;
  expiringLotsCount(stockPointIds: string[], days: number): Promise<number>;
  pendingTransfers(organizationId: string, stockPointIds: string[]): Promise<PendingTransferCounts>;
  valueByPoint(stockPointIds: string[]): Promise<PointValueRow[]>;
  productByPoint(organizationId: string, productId: string, stockPointIds: string[]): Promise<ProductPointStockRow[]>;
  lots(productId: string, stockPointIds: string[]): Promise<LotRow[]>;
  lastMovements(productId: string, stockPointIds: string[], limit: number): Promise<MovementRow[]>;
  /** Produtos da Organização entre os IDs dados (para validar parâmetros). */
  existingProductIds(organizationId: string, productIds: string[]): Promise<string[]>;
  upsertParameters(organizationId: string, items: StockParameterInput[]): Promise<void>;
  movements(filter: MovementFilter): Promise<{ items: MovementLedgerRow[]; total: number }>;
  /** Kardex de um produto num ponto: saldo inicial, entradas, saídas e saldo final do período. */
  kardex(stockPointId: string, productId: string, from: Date, to: Date): Promise<KardexSummary>;
}
