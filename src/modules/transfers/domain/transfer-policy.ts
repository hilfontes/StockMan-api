import { AuthContext, Role } from '@/shared/domain/auth-context';
import { AccessDeniedError, BusinessRuleViolationError } from '@/shared/domain/errors/domain.error';

export const TRANSFER_STATUSES = [
  'DRAFT',
  'SUBMITTED',
  'APPROVED',
  'AWAITING_DESTINATION',
  'SHIPPED',
  'RECEIVED',
  'RECEIVED_WITH_DISCREPANCIES',
  'CLOSED',
  'REJECTED',
  'CANCELLED',
] as const;
export type TransferStatus = (typeof TRANSFER_STATUSES)[number];

export const TRANSFER_TYPES = ['INTERNAL', 'INTER_UNIT', 'REPLENISHMENT', 'REQUISITION_FULFILMENT', 'RETURN'] as const;
export type TransferType = (typeof TRANSFER_TYPES)[number];

/** Separadores de estado (UC-T01 5). */
export const TRANSFER_TABS = {
  ALL: [...TRANSFER_STATUSES],
  DRAFT: ['DRAFT'],
  SUBMITTED: ['SUBMITTED', 'AWAITING_DESTINATION'],
  APPROVED: ['APPROVED'],
  SHIPPED: ['SHIPPED'],
  RECEIVED: ['RECEIVED'],
  DISCREPANCIES: ['RECEIVED_WITH_DISCREPANCIES'],
  CLOSED: ['CLOSED'],
  CANCELLED: ['CANCELLED', 'REJECTED'],
} as const satisfies Record<string, readonly TransferStatus[]>;
export type TransferTab = keyof typeof TRANSFER_TABS;

/** Estados em que a remessa ainda não saiu da origem (UC-T07 2.4). */
export const CANCELLABLE_STATUSES: readonly TransferStatus[] = ['DRAFT', 'SUBMITTED', 'APPROVED', 'AWAITING_DESTINATION'];
/** Estados com reserva ativa na origem (regra 4.1). */
export const RESERVED_STATUSES: readonly TransferStatus[] = ['APPROVED', 'AWAITING_DESTINATION'];
/** Estados após a expedição em que a Guia de Remessa existe (UC-T04 A3). */
export const GUIDE_STATUSES: readonly TransferStatus[] = ['SHIPPED', 'RECEIVED', 'RECEIVED_WITH_DISCREPANCIES', 'CLOSED'];

export type TransferAction =
  | 'EDIT'
  | 'DELETE'
  | 'SUBMIT'
  | 'WITHDRAW'
  | 'APPROVE'
  | 'REJECT'
  | 'ACCEPT'
  | 'DECLINE'
  | 'SHIP'
  | 'RECEIVE'
  | 'REFUSE'
  | 'RESOLVE'
  | 'CANCEL'
  | 'DUPLICATE'
  | 'PRINT_GUIDE';

const MANAGERS: readonly Role[] = ['SUPER_ADMIN', 'BU_ADMIN', 'STOCK_MANAGER'];
const OPERATORS: readonly Role[] = [...MANAGERS, 'WAREHOUSE_OPERATOR'];

/** Factos de uma remessa necessários para decidir permissões (sem base de dados). */
export interface TransferFacts {
  status: TransferStatus;
  number: string | null;
  createdById: string;
  originStockPointId: string;
  destinationStockPointId: string;
  originBusinessUnitId: string;
  destinationBusinessUnitId: string;
  originAllowsSelfApproval: boolean;
  destinationAllowsSelfApproval: boolean;
}

export interface TransferViewer {
  actor: AuthContext;
  /** Todos os pontos acessíveis ao utilizador na Organização (sem filtro de contexto). */
  accessiblePointIds: ReadonlySet<string>;
}

/**
 * Ações disponíveis para o utilizador numa remessa, conforme estado e perfil
 * (UC-T01 7.11, UC-T02 A4/A6, UC-T03, UC-T04, UC-T05, UC-T06, UC-T07).
 */
export function availableActions(viewer: TransferViewer, t: TransferFacts): TransferAction[] {
  const { actor, accessiblePointIds } = viewer;
  const isManager = MANAGERS.includes(actor.role);
  const isOperator = OPERATORS.includes(actor.role);
  const atOrigin = accessiblePointIds.has(t.originStockPointId);
  const atDestination = accessiblePointIds.has(t.destinationStockPointId);
  const isCreator = t.createdById === actor.userId;
  const originManager = isManager && atOrigin;
  const destinationManager = isManager && atDestination;
  const actions: TransferAction[] = [];

  switch (t.status) {
    case 'DRAFT':
      if (isCreator || originManager) {
        actions.push('EDIT', 'SUBMIT', 'CANCEL');
        if (!t.number) actions.push('DELETE');
      }
      break;
    case 'SUBMITTED':
      if (originManager && (!isCreator || t.originAllowsSelfApproval)) actions.push('APPROVE', 'REJECT');
      if (isCreator) actions.push('WITHDRAW');
      if (isCreator || originManager) actions.push('CANCEL');
      break;
    case 'AWAITING_DESTINATION':
      if (destinationManager && (!isCreator || t.destinationAllowsSelfApproval)) actions.push('ACCEPT', 'DECLINE');
      if (originManager) actions.push('CANCEL');
      break;
    case 'APPROVED':
      if (isOperator && atOrigin) actions.push('SHIP');
      if (originManager) actions.push('CANCEL');
      break;
    case 'SHIPPED':
      if (isOperator && atDestination) actions.push('RECEIVE');
      if (destinationManager) actions.push('REFUSE');
      break;
    case 'RECEIVED_WITH_DISCREPANCIES':
      if (originManager || destinationManager) actions.push('RESOLVE');
      break;
    default:
      break;
  }
  if (GUIDE_STATUSES.includes(t.status) && (atOrigin || atDestination)) actions.push('PRINT_GUIDE');
  if (originManager) actions.push('DUPLICATE');
  return actions;
}

/** Próxima ação a destacar na lista (botão primário — UC-T01 7.11). */
export function primaryAction(actions: TransferAction[]): TransferAction | null {
  for (const a of ['APPROVE', 'ACCEPT', 'SHIP', 'RECEIVE', 'RESOLVE', 'SUBMIT'] as const) {
    if (actions.includes(a)) return a;
  }
  return null;
}

const STATUS_HINT: Partial<Record<TransferAction, string>> = {
  APPROVE: 'Só remessas submetidas podem ser aprovadas',
  REJECT: 'Só remessas submetidas podem ser rejeitadas',
  ACCEPT: 'A remessa não aguarda aceitação do destino',
  DECLINE: 'A remessa não aguarda aceitação do destino',
  SHIP: 'Só remessas aprovadas (e aceites pelo destino) podem ser expedidas',
  RECEIVE: 'Só remessas em trânsito podem ser recebidas',
  REFUSE: 'Só remessas em trânsito podem ser recusadas',
  RESOLVE: 'A remessa não tem divergências por tratar',
  CANCEL: 'Uma remessa expedida já não pode ser cancelada; registe a receção e, se necessário, uma devolução',
  EDIT: 'Só rascunhos podem ser editados',
  SUBMIT: 'Só rascunhos podem ser submetidos',
  DELETE: 'Só rascunhos nunca submetidos podem ser eliminados',
  WITHDRAW: 'Só remessas submetidas (ainda não aprovadas) podem voltar a rascunho',
  PRINT_GUIDE: 'A Guia de Remessa só existe após a expedição',
};

/** Lança erro explícito quando a ação não é permitida (estado errado → 422; sem permissão → 403). */
export function assertAction(viewer: TransferViewer, t: TransferFacts, action: TransferAction): void {
  if (availableActions(viewer, t).includes(action)) return;
  const asAnyone = availableActions(
    { actor: { ...viewer.actor, role: 'SUPER_ADMIN', userId: '__other__' }, accessiblePointIds: new Set([t.originStockPointId, t.destinationStockPointId]) },
    { ...t, originAllowsSelfApproval: true, destinationAllowsSelfApproval: true },
  );
  const creatorOnly = action === 'WITHDRAW' && t.status === 'SUBMITTED';
  if (!asAnyone.includes(action) && !creatorOnly) {
    throw new BusinessRuleViolationError(STATUS_HINT[action] ?? 'Operação não permitida no estado atual', 'TRANSFER_INVALID_STATE');
  }
  if ((action === 'APPROVE' || action === 'ACCEPT') && t.createdById === viewer.actor.userId) {
    throw new AccessDeniedError('O criador não pode aprovar a própria remessa (segregação de funções)');
  }
  throw new AccessDeniedError('Não tem permissão para esta operação nesta remessa');
}

/** Tipo automático (UC-T02 2.3): Interna / Entre Unidades; Reposição quando indicado. */
export function resolveTransferType(
  originBusinessUnitId: string,
  destinationBusinessUnitId: string,
  requested?: TransferType,
): TransferType {
  if (requested === 'REPLENISHMENT') return 'REPLENISHMENT';
  return originBusinessUnitId === destinationBusinessUnitId ? 'INTERNAL' : 'INTER_UNIT';
}

/** Regras 2.1/2.2: aprovação automática e dupla aprovação. */
export function approvalRoute(input: {
  sameBusinessUnit: boolean;
  originRequiresInternalApproval: boolean;
}): { autoApprove: boolean; requiresDestinationApproval: boolean } {
  if (!input.sameBusinessUnit) return { autoApprove: false, requiresDestinationApproval: true };
  return { autoApprove: !input.originRequiresInternalApproval, requiresDestinationApproval: false };
}

/** Remessa em trânsito há mais dias do que o limite configurado (UC-T01 A3). */
export function isOverdue(status: TransferStatus, shippedAt: Date | null, expectedArrival: Date | null, alertDays: number, now = new Date()): boolean {
  if (status !== 'SHIPPED' || !shippedAt) return false;
  const today = startOfDay(now);
  if (expectedArrival && startOfDay(expectedArrival) < today) return true;
  return now.getTime() - shippedAt.getTime() > alertDays * 24 * 3600 * 1000;
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}
