import { Permission, Role } from '@/shared/domain/auth-context';

export const NOTIFIER = Symbol('INotifier');

export type NotificationPriority = 'LOW' | 'NORMAL' | 'HIGH';

export const NOTIFICATION_GROUPS = {
  TRANSFERS: 'Remessas',
  REQUISITIONS: 'Requisições',
  STOCK: 'Stock e validades',
  INVENTORY: 'Inventário e ajustes',
  SUPPLIERS: 'Fornecedores',
} as const;
export type NotificationGroup = keyof typeof NOTIFICATION_GROUPS;

/**
 * Catálogo dos tipos de notificação (fonte única para os módulos de negócio, as tarefas
 * agendadas e o ecrã de preferências). Cada tipo pode ter o email desativado pelo utilizador;
 * a notificação no sistema mantém-se sempre (UC-S11 "Preferências").
 */
export const NOTIFICATION_TYPES = {
  // Remessas (00-visao-geral 5, UC-T02 a UC-T07)
  TRANSFER_SUBMITTED: { group: 'TRANSFERS', label: 'Remessa submetida para aprovação' },
  TRANSFER_AWAITING_ACCEPTANCE: { group: 'TRANSFERS', label: 'Remessa entre UN a aguardar aceitação do destino' },
  TRANSFER_APPROVED: { group: 'TRANSFERS', label: 'Remessa aprovada (preparar expedição)' },
  TRANSFER_REJECTED: { group: 'TRANSFERS', label: 'Remessa rejeitada ou recusada' },
  TRANSFER_SHIPPED: { group: 'TRANSFERS', label: 'Remessa expedida a caminho do ponto' },
  TRANSFER_RECEIVED: { group: 'TRANSFERS', label: 'Remessa recebida no destino' },
  TRANSFER_DISCREPANCY: { group: 'TRANSFERS', label: 'Divergência registada numa remessa' },
  TRANSFER_CANCELLED: { group: 'TRANSFERS', label: 'Remessa cancelada' },
  TRANSFER_IN_TRANSIT_OVERDUE: { group: 'TRANSFERS', label: 'Remessa em trânsito há demasiados dias' },
  // Requisições (UC-T09)
  REQUISITION_SUBMITTED: { group: 'REQUISITIONS', label: 'Requisição submetida ao seu ponto' },
  REQUISITION_FULFILLED: { group: 'REQUISITIONS', label: 'Requisição atendida (total ou parcialmente)' },
  REQUISITION_REFUSED: { group: 'REQUISITIONS', label: 'Requisição recusada' },
  // Stock e validades (UC-S11)
  STOCK_OUT: { group: 'STOCK', label: 'Produto passou a Sem Stock' },
  LOW_STOCK_DIGEST: { group: 'STOCK', label: 'Resumo diário de stock baixo (08:00)' },
  LOTS_EXPIRING: { group: 'STOCK', label: 'Lotes a expirar nos próximos 7 dias (semanal)' },
  LOT_EXPIRED: { group: 'STOCK', label: 'Lote expirado com stock' },
  // Inventário e ajustes (UC-S08, UC-S09)
  INVENTORY_PENDING_APPROVAL: { group: 'INVENTORY', label: 'Inventário a aguardar aprovação da regularização' },
  INVENTORY_REGULARIZED: { group: 'INVENTORY', label: 'Inventário aprovado e regularizado' },
  INVENTORY_RETURNED: { group: 'INVENTORY', label: 'Inventário devolvido para revisão' },
  ADJUSTMENT_PENDING_APPROVAL: { group: 'INVENTORY', label: 'Ajuste a aguardar aprovação' },
  ADJUSTMENT_APPROVED: { group: 'INVENTORY', label: 'Ajuste aprovado' },
  ADJUSTMENT_REJECTED: { group: 'INVENTORY', label: 'Ajuste rejeitado' },
  // Fornecedores (UC-T08, UC-T10)
  SUPPLIER_RECEIPT_PENDING_APPROVAL: { group: 'SUPPLIERS', label: 'Receção com variação de custo a aguardar aprovação' },
  SUPPLIER_RETURN_PENDING_APPROVAL: { group: 'SUPPLIERS', label: 'Devolução a fornecedor a aguardar aprovação' },
  SUPPLIER_RETURN_DECIDED: { group: 'SUPPLIERS', label: 'Devolução a fornecedor aprovada ou rejeitada' },
} as const satisfies Record<string, { group: NotificationGroup; label: string }>;
export type NotificationType = keyof typeof NOTIFICATION_TYPES;

export function isNotificationType(value: string): value is NotificationType {
  return Object.prototype.hasOwnProperty.call(NOTIFICATION_TYPES, value);
}

/** Perfis usados como destinatários (ver resolução em modules/notifications/domain/recipient-rules). */
export const RECIPIENT_ROLES = {
  /** Aprovadores de remessas (UC-T03): gestores com acesso ao ponto, incluindo o Super Admin. */
  APPROVERS: ['SUPER_ADMIN', 'BU_ADMIN', 'STOCK_MANAGER'],
  /** "Gestores do ponto" (eventos informativos): Admin da UN e Gestor de Stock com acesso ao ponto. */
  MANAGERS: ['BU_ADMIN', 'STOCK_MANAGER'],
  /** "Gestores e operadores do ponto". */
  OPERATORS: ['BU_ADMIN', 'STOCK_MANAGER', 'WAREHOUSE_OPERATOR'],
} as const satisfies Record<string, readonly Role[]>;

/**
 * Destinatários de uma notificação. A união dos critérios é deduplicada; só utilizadores
 * ativos da Organização. O autor do evento (`actorId`) nunca é notificado.
 */
export interface RecipientSpec {
  /** Utilizadores concretos (criador, requisitante…); valores vazios são ignorados */
  userIds?: Array<string | null | undefined>;
  /** Utilizadores com acesso a algum destes pontos e com um dos perfis (ou permissões) indicados */
  stockPoints?: { ids: string[]; roles: readonly Role[]; permissions?: readonly Permission[] };
  /** Administradores (BU_ADMIN) destas UN */
  businessUnitAdmins?: string[];
  /** Super Admins da Organização */
  superAdmins?: boolean;
}

export interface NotifyInput {
  organizationId: string;
  type: NotificationType;
  recipients: RecipientSpec;
  /** Quem desencadeou o evento (não é notificado) */
  actorId?: string | null;
  title: string;
  body?: string;
  /** Caminho no frontend (ex.: /remessas/<id>) */
  link?: string;
  entity?: { type: string; id: string };
  priority?: NotificationPriority;
  /** false = só no sistema; por omissão envia email a quem o tiver ativo para o tipo */
  email?: boolean;
  /** Pares rótulo/valor apresentados no email */
  details?: Array<[string, string]>;
}

/**
 * Notificações no sistema (sino) e por email. Chamar depois de a transação do negócio estar
 * confirmada: `notify` nunca lança erro (as falhas ficam registadas no log).
 */
export interface INotifier {
  notify(input: NotifyInput): Promise<void>;
}
