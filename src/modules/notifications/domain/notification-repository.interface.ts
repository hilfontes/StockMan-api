import { NotificationPriority } from '@/shared/application/ports/notifier.port';
import { CandidateUser } from './recipient-rules';

export const NOTIFICATION_REPOSITORY = Symbol('INotificationRepository');

export interface RecipientUser extends CandidateUser {
  name: string;
  email: string;
  emailNotifications: boolean;
  emailPreferences: unknown;
}

export interface NewNotification {
  organizationId: string | null;
  userId: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  entityType: string | null;
  entityId: string | null;
  priority: NotificationPriority;
  emailedAt: Date | null;
}

export interface NotificationRow {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  entityType: string | null;
  entityId: string | null;
  priority: string;
  readAt: Date | null;
  emailedAt: Date | null;
  createdAt: Date;
}

export interface NotificationListFilter {
  userId: string;
  unreadOnly: boolean;
  page: number;
  pageSize: number;
}

export interface UserPreferences {
  emailNotifications: boolean;
  emailPreferences: unknown;
  email: string;
}

// ─── Tarefas agendadas ───────────────────────────────────────────────────────

export interface AlertDigestRow {
  organizationId: string;
  stockPointId: string;
  stockPointName: string;
  businessUnitId: string;
  productName: string;
  sku: string;
  level: 'LOW' | 'OUT';
  quantity: number;
  minStock: number;
}

export interface LotRow {
  id: string;
  organizationId: string;
  stockPointId: string;
  stockPointName: string;
  businessUnitId: string;
  productName: string;
  sku: string;
  lotNumber: string;
  expiryDate: Date;
  quantity: number;
}

export interface ShippedTransferRow {
  id: string;
  organizationId: string;
  number: string | null;
  originStockPointId: string;
  destinationStockPointId: string;
  originName: string;
  destinationName: string;
  originBusinessUnitId: string;
  destinationBusinessUnitId: string;
  shippedAt: Date | null;
  expectedArrivalDate: Date | null;
  transitAlertDays: number;
}

export interface StockOutAlertRow {
  id: string;
  organizationId: string;
  stockPointId: string;
  stockPointName: string;
  productName: string;
  sku: string;
  level: string;
  status: string;
}

// ─── Fila de emails (Plataforma) ─────────────────────────────────────────────

export interface OutboxFilter {
  page: number;
  pageSize: number;
  status?: string;
  template?: string;
  search?: string;
}

/** Linha da fila sem corpo nem anexos (podem conter links de redefinição de password). */
export interface OutboxRow {
  id: string;
  organizationId: string | null;
  organizationName: string | null;
  toAddress: string;
  subject: string;
  template: string;
  status: string;
  attempts: number;
  lastError: string | null;
  createdAt: Date;
  sentAt: Date | null;
  hasAttachments: boolean;
}

export interface INotificationRepository {
  // Envio
  recipientCandidates(organizationId: string): Promise<RecipientUser[]>;
  pointUnits(organizationId: string, pointIds: string[]): Promise<Map<string, string>>;
  create(rows: NewNotification[]): Promise<void>;
  /** Pares "userId|entityId" já notificados para o tipo (desde `since`, se indicado). */
  existingKeys(type: string, entityIds: string[], since?: Date): Promise<Set<string>>;

  // Utilizador
  list(filter: NotificationListFilter): Promise<{ items: NotificationRow[]; total: number; unread: number }>;
  unreadCount(userId: string): Promise<number>;
  markRead(userId: string, id: string): Promise<boolean>;
  markAllRead(userId: string): Promise<number>;
  preferences(userId: string): Promise<UserPreferences | null>;
  savePreferences(userId: string, emailNotifications: boolean, emailPreferences: Record<string, boolean>): Promise<void>;

  // Tarefas agendadas
  openAlerts(): Promise<AlertDigestRow[]>;
  lotsExpiringWithin(days: number): Promise<LotRow[]>;
  lotsExpiredSince(days: number): Promise<LotRow[]>;
  shippedTransfers(): Promise<ShippedTransferRow[]>;
  stockOutAlerts(ids: string[]): Promise<StockOutAlertRow[]>;

  // Fila de emails
  listOutbox(filter: OutboxFilter): Promise<{ items: OutboxRow[]; total: number }>;
  outboxTemplates(): Promise<string[]>;
  outboxStatus(id: string): Promise<string | null>;
  resetForResend(id: string): Promise<void>;
}
