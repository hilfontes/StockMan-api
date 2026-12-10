import { AlertDocumentType, AlertLevel, OpenAlertStatus, OriginCandidate } from './replenishment-rules';

export const REPLENISHMENT_REPOSITORY = Symbol('IReplenishmentRepository');

export interface AlertFilter {
  organizationId: string;
  /** Pontos do contexto (já intersetados com o acesso do utilizador). */
  scopeIds: string[];
  status?: OpenAlertStatus;
  level?: AlertLevel;
  categoryId?: string;
  search?: string;
  page: number;
  pageSize: number;
}

export interface AlertRow {
  id: string;
  status: OpenAlertStatus;
  level: AlertLevel;
  openedAt: Date;
  document: { type: AlertDocumentType; id: string; number: string | null } | null;
  stockPoint: { id: string; code: string; name: string; businessUnitId: string; businessUnitCode: string; businessUnitName: string };
  product: {
    id: string;
    sku: string;
    name: string;
    unitCode: string;
    categoryId: string;
    categoryName: string;
    costPrice: number;
    preferredSupplier: { id: string; name: string } | null;
    packagingFactors: number[];
  };
  quantity: number;
  reserved: number;
  available: number;
  minStock: number;
  maxStock: number | null;
  incoming: number;
  dailyConsumption: number;
  daysLeft: number | null;
}

export interface AlertKpis {
  open: number;
  out: number;
  low: number;
  inProgress: number;
}

export interface IReplenishmentRepository {
  /** Sincroniza os alertas da Organização (abre/fecha/nível) e a ligação aos documentos. */
  sync(organizationId: string): Promise<void>;
  list(filter: AlertFilter): Promise<{ items: AlertRow[]; total: number }>;
  kpis(organizationId: string, scopeIds: string[]): Promise<AlertKpis>;
  /** Stock disponível e mínimo dos produtos em todos os pontos ativos da Organização. */
  originCandidates(organizationId: string, productIds: string[]): Promise<Map<string, OriginCandidate[]>>;
}
