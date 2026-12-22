export const ROLES = [
  'PLATFORM_ADMIN',
  'SUPER_ADMIN',
  'BU_ADMIN',
  'STOCK_MANAGER',
  'WAREHOUSE_OPERATOR',
  'VIEWER',
] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = ['MANAGE_CATALOG', 'APPROVE_ADJUSTMENTS', 'VIEW_ALL_BUSINESS_UNITS', 'SELL'] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const RECORD_STATUSES = ['ACTIVE', 'INACTIVE'] as const;
export type RecordStatus = (typeof RECORD_STATUSES)[number];

/**
 * Quem está a executar a operação. Construído a partir da base de dados em cada pedido
 * (as alterações de perfil/pontos têm efeito imediato — UC-S03 A1).
 */
export interface AuthContext {
  userId: string;
  email: string;
  name: string;
  role: Role;
  /** null apenas para PLATFORM_ADMIN */
  organizationId: string | null;
  /** null para PLATFORM_ADMIN e SUPER_ADMIN */
  businessUnitId: string | null;
  permissions: Permission[];
  /** true = todos os pontos da UN do utilizador */
  allStockPoints: boolean;
  /** pontos atribuídos quando allStockPoints = false */
  stockPointIds: string[];
  /** Sessão no servidor do pedido em curso (UC-A03); ausente fora de pedidos HTTP */
  sessionId?: string;
}
