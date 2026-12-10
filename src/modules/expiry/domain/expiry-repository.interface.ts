import { ExpirySort } from './expiry-policy';

export const EXPIRY_REPOSITORY = Symbol('IExpiryRepository');

export interface ExpiryLotFilter {
  organizationId: string;
  scopeIds: string[];
  /** Limites inclusivos de dias para expirar; 'PRODUCT' = dias de alerta do produto. */
  window: { min?: number; max?: number | 'PRODUCT' };
  search?: string;
  categoryId?: string;
  onPromotion?: boolean;
  sort: ExpirySort;
  order: 'asc' | 'desc';
  page: number;
  pageSize: number;
}

export interface ExpiryLotRow {
  id: string;
  lotNumber: string;
  expiryDate: Date;
  daysToExpire: number;
  quantity: number;
  value: number;
  onPromotion: boolean;
  stockPoint: { id: string; code: string; name: string };
  businessUnit: { id: string; code: string; name: string };
  product: { id: string; sku: string; name: string; unitCode: string; costPrice: number; expiryAlertDays: number; categoryName: string };
}

export interface ExpiryKpis {
  expired: { count: number; value: number };
  expiring7: { count: number; value: number };
  expiring30: { count: number; value: number };
  /** Valor dos lotes expirados e a expirar nos próximos 30 dias. */
  valueAtRisk: number;
}

export interface IExpiryRepository {
  list(f: ExpiryLotFilter): Promise<{ items: ExpiryLotRow[]; total: number }>;
  kpis(organizationId: string, scopeIds: string[]): Promise<ExpiryKpis>;
  findLot(organizationId: string, id: string): Promise<{ id: string; stockPointId: string; productId: string; lotNumber: string; onPromotion: boolean } | null>;
  setPromotion(organizationId: string, id: string, onPromotion: boolean): Promise<void>;
}
