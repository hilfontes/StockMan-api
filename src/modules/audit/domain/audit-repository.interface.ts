import type { AuditResult, AuditSeverity } from '@/shared/application/ports/audit-log.port';
import type { AuditCategory } from '@/shared/infrastructure/audit/audit-catalog';
import type { SealedAuditChainRow } from './audit-chain';
import type { AuditScope } from './audit-scope';

export const AUDIT_QUERY_REPOSITORY = Symbol('IAuditQueryRepository');

export interface AuditSearchFilters {
  /** Início (inclusive) e fim (exclusive) do período, já convertidos para instantes UTC */
  from?: Date;
  to?: Date;
  userId?: string;
  /** Pesquisa no nome ou email do utilizador */
  user?: string;
  actions?: string[];
  categories?: AuditCategory[];
  result?: AuditResult;
  severities?: AuditSeverity[];
  entityType?: string;
  entityId?: string;
  /** Prefixo do IP */
  ip?: string;
  /** Pesquisa livre: ação (código e nome), entidade, email, IP, detalhes e valores antes/depois */
  search?: string;
}

export interface AuditListRow {
  id: string;
  seq: string;
  createdAt: Date;
  organizationId: string | null;
  organizationName: string | null;
  userId: string | null;
  userEmail: string | null;
  userName: string | null;
  action: string;
  result: string;
  severity: string;
  entityType: string;
  entityId: string | null;
  ip: string | null;
  sealed: boolean;
}

export interface AuditExportRow extends AuditListRow {
  userAgent: string | null;
  sessionId: string | null;
  details: unknown;
  chainIndex: string | null;
  hash: string | null;
}

export interface AuditDetailRow extends SealedAuditChainRow {
  organizationName: string | null;
  userName: string | null;
}

export interface AuditStatsData {
  lastLogins: Array<{ id: string; createdAt: Date; userId: string | null; userEmail: string | null; userName: string | null; ip: string | null; userAgent: string | null }>;
  eventsLast24h: number;
  failedLast24h: number;
  loginFailuresLast24h: number;
  highCriticalLast7d: number;
}

export interface AuditChainStatus {
  sealed: number;
  unsealed: number;
  lastVerification: { at: Date; ok: boolean; userEmail: string | null } | null;
}

export interface IAuditQueryRepository {
  list(scope: AuditScope, filters: AuditSearchFilters, page: { offset: number; limit: number }): Promise<{ items: AuditListRow[]; total: number }>;
  exportRows(scope: AuditScope, filters: AuditSearchFilters, limit: number): Promise<AuditExportRow[]>;
  get(scope: AuditScope, id: string): Promise<AuditDetailRow | null>;
  stats(scope: AuditScope, now: Date): Promise<AuditStatsData>;
  chainStatus(): Promise<AuditChainStatus>;
  /** Nome legível das entidades (nº do documento, nome, SKU…) por tipo e id */
  entityNames(scope: AuditScope, refs: Array<{ entityType: string; entityId: string | null }>): Promise<Map<string, string>>;
  organizationName(id: string): Promise<string | null>;
  businessUnitName(organizationId: string, id: string): Promise<string | null>;
}

export function entityKey(entityType: string, entityId: string): string {
  return `${entityType}:${entityId}`;
}
