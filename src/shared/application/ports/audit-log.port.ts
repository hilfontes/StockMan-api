export const AUDIT_LOG = Symbol('IAuditLog');

export type AuditResult = 'SUCCESS' | 'FAILED';
/** Criticidade do evento (UC-A05, recomendação 1) */
export type AuditSeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface AuditEntry {
  organizationId: string | null;
  userId: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  /** Informação adicional (motivo, tipo de falha, método 2FA, filtros de relatório…) */
  details?: unknown;
  /** Por omissão: o do catálogo da auditoria (audit-catalog.ts), normalmente SUCCESS */
  result?: AuditResult;
  /** Por omissão: a do catálogo da auditoria (audit-catalog.ts), normalmente LOW */
  severity?: AuditSeverity;
  /** Por omissão: o do utilizador autenticado no pedido (ou o email tentado num login falhado) */
  userEmail?: string | null;
  /** Por omissão: a sessão do pedido em curso */
  sessionId?: string | null;
}

/**
 * Trilha de auditoria append-only (regra transversal 7.5, UC-A05). O IP, o User-Agent, o
 * email e a sessão do pedido em curso são acrescentados automaticamente pelo adaptador.
 * As linhas não podem ser alteradas nem eliminadas (triggers na base de dados).
 */
export interface IAuditLog {
  record(entry: AuditEntry): Promise<void>;
}
