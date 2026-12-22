import type { AuditResult, AuditSeverity } from '@/shared/application/ports/audit-log.port';

/**
 * Catálogo da trilha de auditoria (UC-A05): categoria, criticidade e resultado por omissão de
 * cada ação, e os nomes em português apresentados na interface e nas exportações.
 * Ações desconhecidas têm um nome gerado a partir do código (ex.: TRANSFER_X → "Remessa: x").
 */

export const AUDIT_CATEGORIES = [
  'AUTH',
  'ACCOUNT',
  'SECURITY',
  'DOCUMENTS',
  'CATALOG',
  'ADMINISTRATION',
  'PLATFORM',
  'REPORTS',
  'AUDIT',
  'OTHER',
] as const;
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

export const AUDIT_CATEGORY_LABELS: Record<AuditCategory, string> = {
  AUTH: 'Autenticação',
  ACCOUNT: 'Conta',
  SECURITY: 'Segurança',
  DOCUMENTS: 'Documentos e Stock',
  CATALOG: 'Catálogo',
  ADMINISTRATION: 'Administração',
  PLATFORM: 'Plataforma',
  REPORTS: 'Relatórios',
  AUDIT: 'Auditoria',
  OTHER: 'Outros',
};

export const AUDIT_SEVERITIES: readonly AuditSeverity[] = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
export const AUDIT_SEVERITY_LABELS: Record<AuditSeverity, string> = { LOW: 'Baixa', MEDIUM: 'Média', HIGH: 'Alta', CRITICAL: 'Crítica' };
export const AUDIT_RESULT_LABELS: Record<AuditResult, string> = { SUCCESS: 'Sucesso', FAILED: 'Falhado' };

/** Nome em português do tipo de entidade (coluna entityType). */
export const AUDIT_ENTITY_LABELS: Record<string, string> = {
  User: 'Utilizador',
  Session: 'Sessão',
  Organization: 'Organização',
  BusinessUnit: 'Unidade de Negócio',
  StockPoint: 'Ponto de Stock',
  Product: 'Produto',
  Category: 'Categoria',
  Supplier: 'Fornecedor',
  UnitOfMeasure: 'Unidade de medida',
  Transfer: 'Remessa',
  Requisition: 'Requisição',
  SupplierReceipt: 'Receção de fornecedor',
  SupplierReturn: 'Devolução a fornecedor',
  Inventory: 'Inventário',
  Adjustment: 'Ajuste',
  Sale: 'Venda',
  StockLot: 'Lote',
  StockBalance: 'Parâmetros de stock',
  Report: 'Relatório',
  ReportSchedule: 'Agendamento de relatório',
  AuditLog: 'Trilha de auditoria',
  PlatformSettings: 'Configurações da plataforma',
  SecuritySettings: 'Configurações de segurança',
  Notification: 'Notificação',
};

/** Categoria por tipo de entidade (usada quando a ação não tem categoria própria). */
const ENTITY_CATEGORY: Record<string, AuditCategory> = {
  Session: 'AUTH',
  Organization: 'PLATFORM',
  PlatformSettings: 'PLATFORM',
  SecuritySettings: 'SECURITY',
  BusinessUnit: 'ADMINISTRATION',
  StockPoint: 'ADMINISTRATION',
  User: 'ADMINISTRATION',
  Product: 'CATALOG',
  Category: 'CATALOG',
  Supplier: 'CATALOG',
  UnitOfMeasure: 'CATALOG',
  Transfer: 'DOCUMENTS',
  Requisition: 'DOCUMENTS',
  SupplierReceipt: 'DOCUMENTS',
  SupplierReturn: 'DOCUMENTS',
  Inventory: 'DOCUMENTS',
  Adjustment: 'DOCUMENTS',
  Sale: 'DOCUMENTS',
  StockLot: 'DOCUMENTS',
  StockBalance: 'DOCUMENTS',
  Report: 'REPORTS',
  ReportSchedule: 'REPORTS',
  AuditLog: 'AUDIT',
};

export function entityCategoryMap(): Readonly<Record<string, AuditCategory>> {
  return ENTITY_CATEGORY;
}

interface ActionDef {
  label: string;
  /** Categoria própria (sobrepõe-se à do tipo de entidade) */
  category?: AuditCategory;
  severity?: AuditSeverity;
  result?: AuditResult;
}

const A = (label: string, category?: AuditCategory, severity?: AuditSeverity, result?: AuditResult): ActionDef => ({ label, category, severity, result });

/** Ações conhecidas. Ordem = ordem de apresentação no filtro "Ação". */
const ACTIONS: Record<string, ActionDef> = {
  // ── Autenticação (UC-A05 1.1) ──
  LOGIN_SUCCEEDED: A('Login com sucesso', 'AUTH'),
  LOGIN_FAILED: A('Login falhado', 'AUTH', 'MEDIUM', 'FAILED'),
  TWO_FACTOR_SUCCEEDED: A('Verificação 2FA com sucesso', 'AUTH'),
  TWO_FACTOR_FAILED: A('Verificação 2FA falhada', 'AUTH', 'MEDIUM', 'FAILED'),
  TWO_FACTOR_LOCKED: A('2FA bloqueado por tentativas falhadas', 'SECURITY', 'HIGH', 'FAILED'),
  PASSWORD_VERIFICATION_FAILED: A('Password atual incorreta', 'SECURITY', 'MEDIUM', 'FAILED'),
  TWO_FACTOR_RECOVERY_CODE_USED: A('Código de recuperação 2FA usado', 'AUTH', 'MEDIUM'),
  LOGOUT: A('Logout', 'AUTH'),
  SESSION_IDLE_TIMEOUT: A('Logout automático por inatividade', 'AUTH'),
  SESSION_EXPIRED: A('Sessão expirada', 'AUTH'),
  SESSION_SUPERSEDED: A('Sessão terminada por novo login', 'AUTH'),
  SESSION_FORCED_LOGOUT: A('Sessão terminada por um administrador', 'AUTH', 'MEDIUM'),
  // ── Conta (UC-A05 1.2) ──
  ACCOUNT_ACTIVATED: A('Conta ativada', 'ACCOUNT'),
  ACCOUNT_LOCKED: A('Conta bloqueada', 'ACCOUNT', 'HIGH'),
  ACCOUNT_UNLOCKED: A('Conta desbloqueada', 'ACCOUNT', 'MEDIUM'),
  PASSWORD_RESET_REQUESTED: A('Pedido de redefinição de password', 'ACCOUNT'),
  PASSWORD_RESET_COMPLETED: A('Password redefinida por email', 'ACCOUNT', 'MEDIUM'),
  PASSWORD_CHANGED: A('Password alterada', 'ACCOUNT', 'MEDIUM'),
  TWO_FACTOR_ENABLED: A('2FA ativado', 'ACCOUNT', 'MEDIUM'),
  TWO_FACTOR_DISABLED: A('2FA desativado', 'ACCOUNT', 'HIGH'),
  TWO_FACTOR_RESET: A('2FA reposto por um administrador', 'ACCOUNT', 'HIGH'),
  TWO_FACTOR_RECOVERY_CODES_REGENERATED: A('Códigos de recuperação 2FA regenerados', 'ACCOUNT', 'MEDIUM'),
  // ── Ações críticas de segurança (UC-A05 1.3) ──
  SELF_UNLOCK_ATTEMPT: A('Tentativa de desbloquear a própria conta', 'SECURITY', 'HIGH', 'FAILED'),
  PASSWORD_RESET_TOKEN_REUSED: A('Reutilização de token de redefinição de password', 'SECURITY', 'HIGH', 'FAILED'),
  PASSWORD_RESET_TOKEN_INVALID: A('Token de redefinição de password inválido', 'SECURITY', 'HIGH', 'FAILED'),
  PASSWORD_RESET_TOKEN_EXPIRED: A('Token de redefinição de password expirado', 'SECURITY', 'HIGH', 'FAILED'),
  EMAIL_RESENT: A('Email reenviado', 'PLATFORM'),
  SECURITY_SETTINGS_CHANGED: A('Configurações de segurança alteradas', 'SECURITY', 'HIGH'),
  PLATFORM_SETTINGS_CHANGED: A('Configurações da plataforma alteradas', 'SECURITY', 'HIGH'),
  ACCESS_DENIED: A('Acesso negado', 'SECURITY', 'MEDIUM', 'FAILED'),
  CROSS_ORGANIZATION_ACCESS_DENIED: A('Tentativa de acesso a outra Organização', 'SECURITY', 'HIGH', 'FAILED'),
  // ── Plataforma (UC-S15) ──
  ORGANIZATION_CREATED: A('Organização criada', 'PLATFORM', 'MEDIUM'),
  ORGANIZATION_UPDATED: A('Organização alterada', 'PLATFORM', 'MEDIUM'),
  ORGANIZATION_DEACTIVATED: A('Organização desativada', 'PLATFORM', 'HIGH'),
  ORGANIZATION_REACTIVATED: A('Organização reativada', 'PLATFORM', 'MEDIUM'),
  ORGANIZATION_SETTINGS_UPDATED: A('Configurações da Organização alteradas', 'ADMINISTRATION', 'MEDIUM'),
  SUPER_ADMIN_CREATED: A('Super Admin de UN criado', 'PLATFORM', 'MEDIUM'),
  SUPER_ADMIN_RECOVERY: A('Recuperação de acesso (novo Super Admin de UN)', 'PLATFORM', 'HIGH'),
  // ── Administração (UC-S01, S02, S03) ──
  USER_CREATED: A('Utilizador criado', 'ADMINISTRATION', 'MEDIUM'),
  USER_UPDATED: A('Utilizador alterado', 'ADMINISTRATION', 'MEDIUM'),
  USER_ROLE_CHANGED: A('Perfil do utilizador alterado', 'ADMINISTRATION', 'MEDIUM'),
  USER_DEACTIVATED: A('Utilizador desativado', 'ADMINISTRATION', 'MEDIUM'),
  USER_REACTIVATED: A('Utilizador reativado', 'ADMINISTRATION', 'MEDIUM'),
  USER_INVITATION_RESENT: A('Convite reenviado', 'ADMINISTRATION'),
  BUSINESS_UNIT_CREATED: A('Unidade de Negócio criada', 'ADMINISTRATION', 'MEDIUM'),
  BUSINESS_UNIT_UPDATED: A('Unidade de Negócio alterada', 'ADMINISTRATION'),
  BUSINESS_UNIT_DEACTIVATED: A('Unidade de Negócio desativada', 'ADMINISTRATION', 'MEDIUM'),
  BUSINESS_UNIT_REACTIVATED: A('Unidade de Negócio reativada', 'ADMINISTRATION', 'MEDIUM'),
  STOCK_POINT_CREATED: A('Ponto de Stock criado', 'ADMINISTRATION'),
  STOCK_POINT_UPDATED: A('Ponto de Stock alterado', 'ADMINISTRATION'),
  STOCK_POINT_DEACTIVATED: A('Ponto de Stock desativado', 'ADMINISTRATION', 'MEDIUM'),
  STOCK_POINT_REACTIVATED: A('Ponto de Stock reativado', 'ADMINISTRATION'),
  // ── Catálogo (UC-S04, S05, S14) ──
  CATEGORY_CREATED: A('Categoria criada', 'CATALOG'),
  CATEGORY_UPDATED: A('Categoria alterada', 'CATALOG'),
  CATEGORY_IMAGE_REPLACED: A('Imagem da categoria substituída', 'CATALOG'),
  CATEGORY_DEACTIVATED: A('Categoria desativada', 'CATALOG', 'MEDIUM'),
  CATEGORY_REACTIVATED: A('Categoria reativada', 'CATALOG'),
  PRODUCT_CREATED: A('Produto criado', 'CATALOG'),
  PRODUCT_UPDATED: A('Produto alterado', 'CATALOG'),
  PRODUCT_DEACTIVATED: A('Produto desativado', 'CATALOG', 'MEDIUM'),
  PRODUCT_REACTIVATED: A('Produto reativado', 'CATALOG'),
  UNIT_OF_MEASURE_CREATED: A('Unidade de medida criada', 'CATALOG'),
  SUPPLIER_CREATED: A('Fornecedor criado', 'CATALOG'),
  SUPPLIER_UPDATED: A('Fornecedor alterado', 'CATALOG'),
  SUPPLIER_STATUS_CHANGED: A('Estado do fornecedor alterado', 'CATALOG', 'MEDIUM'),
  // ── Stock ──
  STOCK_PARAMETERS_UPDATED: A('Mínimos/máximos de stock alterados', 'DOCUMENTS'),
  STOCK_LOT_PROMOTION_UPDATED: A('Promoção de lote alterada', 'DOCUMENTS'),
  // ── Remessas (UC-S06/S07) ──
  TRANSFER_CREATED: A('Remessa criada', 'DOCUMENTS'),
  TRANSFER_DRAFT_UPDATED: A('Rascunho de remessa alterado', 'DOCUMENTS'),
  TRANSFER_DUPLICATED: A('Remessa duplicada', 'DOCUMENTS'),
  TRANSFER_SUBMITTED: A('Remessa submetida', 'DOCUMENTS'),
  TRANSFER_APPROVED: A('Remessa aprovada', 'DOCUMENTS'),
  TRANSFER_REJECTED: A('Remessa rejeitada', 'DOCUMENTS'),
  TRANSFER_WITHDRAWN: A('Remessa retirada', 'DOCUMENTS'),
  TRANSFER_DESTINATION_ACCEPTED: A('Remessa aceite pelo destino', 'DOCUMENTS'),
  TRANSFER_DESTINATION_DECLINED: A('Remessa recusada pelo destino', 'DOCUMENTS'),
  TRANSFER_SHIPPED: A('Remessa expedida', 'DOCUMENTS'),
  TRANSFER_RECEIVED: A('Remessa recebida', 'DOCUMENTS'),
  TRANSFER_REFUSED: A('Remessa recusada na receção', 'DOCUMENTS', 'MEDIUM'),
  TRANSFER_DISCREPANCY_DISPUTED: A('Divergência de remessa contestada', 'DOCUMENTS', 'MEDIUM'),
  TRANSFER_DISCREPANCY_RESOLVED: A('Divergência de remessa resolvida', 'DOCUMENTS', 'MEDIUM'),
  TRANSFER_RETURN_CREATED: A('Remessa de devolução criada', 'DOCUMENTS'),
  TRANSFER_CANCELLED: A('Remessa cancelada', 'DOCUMENTS', 'MEDIUM'),
  TRANSFER_DRAFT_DELETED: A('Rascunho de remessa eliminado', 'DOCUMENTS', 'MEDIUM'),
  // ── Requisições (UC-S13) ──
  REQUISITION_CREATED: A('Requisição criada', 'DOCUMENTS'),
  REQUISITION_DRAFT_UPDATED: A('Rascunho de requisição alterado', 'DOCUMENTS'),
  REQUISITION_DUPLICATED: A('Requisição duplicada', 'DOCUMENTS'),
  REQUISITION_SUBMITTED: A('Requisição submetida', 'DOCUMENTS'),
  REQUISITION_ANALYSIS_STARTED: A('Análise da requisição iniciada', 'DOCUMENTS'),
  REQUISITION_FULFILLED: A('Requisição atendida', 'DOCUMENTS'),
  REQUISITION_PARTIALLY_FULFILLED: A('Requisição parcialmente atendida', 'DOCUMENTS'),
  REQUISITION_FULFILMENT_REDUCED: A('Atendimento da requisição reduzido', 'DOCUMENTS', 'MEDIUM'),
  REQUISITION_FULFILMENT_REVERTED: A('Atendimento da requisição revertido', 'DOCUMENTS', 'MEDIUM'),
  REQUISITION_BALANCE_CLOSED: A('Saldo da requisição fechado', 'DOCUMENTS'),
  REQUISITION_REDIRECTED: A('Requisição redirecionada', 'DOCUMENTS'),
  REQUISITION_REFUSED: A('Requisição recusada', 'DOCUMENTS'),
  REQUISITION_CANCELLED: A('Requisição cancelada', 'DOCUMENTS', 'MEDIUM'),
  REQUISITION_DRAFT_DELETED: A('Rascunho de requisição eliminado', 'DOCUMENTS', 'MEDIUM'),
  // ── Receções de fornecedor (UC-S11) ──
  SUPPLIER_RECEIPT_CREATED: A('Receção de fornecedor criada', 'DOCUMENTS'),
  SUPPLIER_RECEIPT_APPROVAL_REQUESTED: A('Receção enviada para aprovação', 'DOCUMENTS'),
  SUPPLIER_RECEIPT_CONFIRMED: A('Receção confirmada', 'DOCUMENTS'),
  SUPPLIER_RECEIPT_CANCELLED: A('Receção cancelada', 'DOCUMENTS', 'MEDIUM'),
  SUPPLIER_RECEIPT_VOIDED: A('Receção anulada', 'DOCUMENTS', 'HIGH'),
  // ── Devoluções a fornecedor ──
  SUPPLIER_RETURN_CREATED: A('Devolução a fornecedor criada', 'DOCUMENTS'),
  SUPPLIER_RETURN_SUBMITTED: A('Devolução submetida', 'DOCUMENTS'),
  SUPPLIER_RETURN_APPROVED: A('Devolução aprovada', 'DOCUMENTS'),
  SUPPLIER_RETURN_REJECTED: A('Devolução rejeitada', 'DOCUMENTS'),
  SUPPLIER_RETURN_SHIPPED: A('Devolução expedida', 'DOCUMENTS'),
  SUPPLIER_RETURN_RESOLVED: A('Devolução resolvida', 'DOCUMENTS'),
  SUPPLIER_RETURN_NOTE_PRINTED: A('Guia de devolução impressa', 'DOCUMENTS'),
  SUPPLIER_RETURN_NOTE_REPRINTED: A('Guia de devolução reimpressa', 'DOCUMENTS', 'MEDIUM'),
  SUPPLIER_RETURN_CANCELLED: A('Devolução cancelada', 'DOCUMENTS', 'MEDIUM'),
  // ── Inventários (UC-S08) ──
  INVENTORY_CREATED: A('Inventário criado', 'DOCUMENTS'),
  INVENTORY_UPDATED: A('Inventário alterado', 'DOCUMENTS'),
  INVENTORY_COUNT_STARTED: A('Contagem iniciada', 'DOCUMENTS'),
  INVENTORY_COUNTS_SAVED: A('Contagens gravadas', 'DOCUMENTS'),
  INVENTORY_LINE_ADDED: A('Linha não prevista adicionada', 'DOCUMENTS'),
  INVENTORY_COUNT_CLOSED: A('Contagem fechada', 'DOCUMENTS'),
  INVENTORY_RECOUNT_REQUESTED: A('Recontagem pedida', 'DOCUMENTS'),
  INVENTORY_APPROVAL_REQUESTED: A('Inventário enviado para aprovação', 'DOCUMENTS'),
  INVENTORY_RETURNED: A('Inventário devolvido para correção', 'DOCUMENTS'),
  INVENTORY_APPROVED: A('Inventário aprovado', 'DOCUMENTS', 'MEDIUM'),
  INVENTORY_REGULARIZED: A('Stock regularizado pelo inventário', 'DOCUMENTS', 'MEDIUM'),
  INVENTORY_CANCELLED: A('Inventário cancelado', 'DOCUMENTS', 'MEDIUM'),
  // ── Ajustes (UC-S09) ──
  ADJUSTMENT_CREATED: A('Ajuste criado', 'DOCUMENTS'),
  ADJUSTMENT_UPDATED: A('Ajuste alterado', 'DOCUMENTS'),
  ADJUSTMENT_SUBMITTED: A('Ajuste submetido', 'DOCUMENTS'),
  ADJUSTMENT_APPROVED: A('Ajuste aprovado', 'DOCUMENTS', 'MEDIUM'),
  ADJUSTMENT_AUTO_APPROVED: A('Ajuste aprovado automaticamente', 'DOCUMENTS', 'MEDIUM'),
  ADJUSTMENT_REJECTED: A('Ajuste rejeitado', 'DOCUMENTS'),
  ADJUSTMENT_CANCELLED: A('Ajuste cancelado', 'DOCUMENTS', 'MEDIUM'),
  ADJUSTMENT_DELETED: A('Rascunho de ajuste eliminado', 'DOCUMENTS', 'MEDIUM'),
  // ── Vendas (UC-S16) ──
  SALE_ISSUED: A('Venda registada', 'DOCUMENTS'),
  SALE_CANCELLED: A('Venda anulada', 'DOCUMENTS', 'HIGH'),
  SALE_FISCAL_DOCUMENT_SET: A('Fatura associada à venda', 'DOCUMENTS'),
  // ── Relatórios (UC-S12) ──
  REPORT_GENERATED: A('Relatório gerado', 'REPORTS'),
  REPORT_EXPORTED: A('Relatório exportado', 'REPORTS'),
  REPORT_SCHEDULE_CREATED: A('Agendamento de relatório criado', 'REPORTS'),
  REPORT_SCHEDULE_UPDATED: A('Agendamento de relatório alterado', 'REPORTS'),
  REPORT_SCHEDULE_DELETED: A('Agendamento de relatório eliminado', 'REPORTS', 'MEDIUM'),
  REPORT_SCHEDULE_SENT: A('Relatório agendado enviado', 'REPORTS'),
  // ── Auditoria (UC-A05 RNF 4.2) ──
  AUDIT_VIEWED: A('Auditoria consultada', 'AUDIT'),
  AUDIT_EXPORTED: A('Auditoria exportada', 'AUDIT', 'MEDIUM'),
  AUDIT_CHAIN_VERIFIED: A('Integridade da auditoria verificada', 'AUDIT'),
  AUDIT_CHAIN_BROKEN: A('Integridade da auditoria comprometida', 'AUDIT', 'CRITICAL', 'FAILED'),
};

/** Prefixos dos códigos de ação → entidade (para gerar nomes de ações desconhecidas). */
const ACTION_PREFIXES: Array<[string, string]> = [
  ['SUPPLIER_RECEIPT_', 'Receção'],
  ['SUPPLIER_RETURN_', 'Devolução'],
  ['BUSINESS_UNIT_', 'Unidade de Negócio'],
  ['STOCK_POINT_', 'Ponto de Stock'],
  ['TWO_FACTOR_', '2FA'],
  ['ORGANIZATION_', 'Organização'],
  ['REQUISITION_', 'Requisição'],
  ['ADJUSTMENT_', 'Ajuste'],
  ['SALE_', 'Venda'],
  ['INVENTORY_', 'Inventário'],
  ['TRANSFER_', 'Remessa'],
  ['SUPPLIER_', 'Fornecedor'],
  ['CATEGORY_', 'Categoria'],
  ['PRODUCT_', 'Produto'],
  ['PASSWORD_', 'Password'],
  ['ACCOUNT_', 'Conta'],
  ['SESSION_', 'Sessão'],
  ['REPORT_', 'Relatório'],
  ['AUDIT_', 'Auditoria'],
  ['LOGIN_', 'Login'],
  ['USER_', 'Utilizador'],
];

const VERBS: Record<string, string> = {
  CREATED: 'criação',
  UPDATED: 'alteração',
  CHANGED: 'alteração',
  DELETED: 'eliminação',
  REMOVED: 'remoção',
  CANCELLED: 'cancelamento',
  VOIDED: 'anulação',
  APPROVED: 'aprovação',
  REJECTED: 'rejeição',
  SUBMITTED: 'submissão',
  CONFIRMED: 'confirmação',
  SHIPPED: 'expedição',
  RECEIVED: 'receção',
  DEACTIVATED: 'desativação',
  REACTIVATED: 'reativação',
  ACTIVATED: 'ativação',
  ENABLED: 'ativação',
  DISABLED: 'desativação',
  FAILED: 'falha',
  SUCCEEDED: 'sucesso',
  EXPORTED: 'exportação',
  GENERATED: 'geração',
  VIEWED: 'consulta',
  PRINTED: 'impressão',
  CLOSED: 'fecho',
  REVERTED: 'reversão',
  RESET: 'reposição',
};

/** Ações cujo sufixo indica eliminação, cancelamento ou desativação → criticidade média. */
const MEDIUM_SUFFIXES = ['_DELETED', '_CANCELLED', '_VOIDED', '_DEACTIVATED', '_REMOVED'];
const FAILED_SUFFIXES = ['_FAILED', '_DENIED'];

function humanize(code: string): string {
  const text = code.toLowerCase().replace(/_/g, ' ').trim();
  return text ? text[0].toUpperCase() + text.slice(1) : code;
}

/** Nome da ação em português (ações desconhecidas: gerado a partir do código). */
export function auditActionLabel(action: string): string {
  const known = ACTIONS[action];
  if (known) return known.label;
  const prefix = ACTION_PREFIXES.find(([p]) => action.startsWith(p));
  if (prefix) {
    const rest = action.slice(prefix[0].length);
    const verb = VERBS[rest];
    return `${prefix[1]}: ${verb ?? humanize(rest).toLowerCase()}`;
  }
  return humanize(action);
}

export function auditEntityLabel(entityType: string): string {
  return AUDIT_ENTITY_LABELS[entityType] ?? entityType.replace(/([a-z])([A-Z])/g, '$1 $2');
}

/** Categoria: a da ação (se tiver) ou a do tipo de entidade. */
export function auditCategoryOf(action: string, entityType: string): AuditCategory {
  return ACTIONS[action]?.category ?? ENTITY_CATEGORY[entityType] ?? 'OTHER';
}

/** Criticidade por omissão (quando quem regista não a indica). */
export function defaultAuditSeverity(action: string): AuditSeverity {
  const known = ACTIONS[action]?.severity;
  if (known) return known;
  if (MEDIUM_SUFFIXES.some((s) => action.endsWith(s))) return 'MEDIUM';
  if (FAILED_SUFFIXES.some((s) => action.endsWith(s))) return 'MEDIUM';
  return 'LOW';
}

/** Resultado por omissão (quando quem regista não o indica). */
export function defaultAuditResult(action: string): AuditResult {
  const known = ACTIONS[action]?.result;
  if (known) return known;
  return FAILED_SUFFIXES.some((s) => action.endsWith(s)) ? 'FAILED' : 'SUCCESS';
}

/** Ações conhecidas com categoria explícita (para o filtro por categoria em SQL). */
export function actionsWithExplicitCategory(): Array<{ action: string; category: AuditCategory }> {
  return Object.entries(ACTIONS)
    .filter(([, d]) => d.category)
    .map(([action, d]) => ({ action, category: d.category as AuditCategory }));
}

export interface AuditActionInfo {
  code: string;
  label: string;
  category: AuditCategory;
  severity: AuditSeverity;
}

/** Catálogo completo para a interface (filtros e legendas). */
export function auditActionCatalog(): AuditActionInfo[] {
  return Object.entries(ACTIONS).map(([code, d]) => ({
    code,
    label: d.label,
    category: d.category ?? 'OTHER',
    severity: d.severity ?? defaultAuditSeverity(code),
  }));
}

/** Códigos de ação cujo nome contém o texto (pesquisa livre em português). */
export function actionsMatchingLabel(text: string): string[] {
  const needle = normalize(text);
  if (needle.length < 3) return [];
  return Object.entries(ACTIONS)
    .filter(([, d]) => normalize(d.label).includes(needle))
    .map(([code]) => code);
}

function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}
