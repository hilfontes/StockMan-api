import { Injectable } from '@nestjs/common';
import { EmailStatus, Prisma } from '@prisma/client';
import { Role } from '@/shared/domain/auth-context';
import { PrismaService } from '@/shared/infrastructure/database/prisma.service';
import {
  AlertDigestRow,
  INotificationRepository,
  LotRow,
  NewNotification,
  NotificationListFilter,
  NotificationRow,
  OutboxFilter,
  OutboxRow,
  RecipientUser,
  ShippedTransferRow,
  StockOutAlertRow,
  UserPreferences,
} from '../domain/notification-repository.interface';

const NOTIFICATION_SELECT = {
  id: true,
  type: true,
  title: true,
  body: true,
  link: true,
  entityType: true,
  entityId: true,
  priority: true,
  readAt: true,
  emailedAt: true,
  createdAt: true,
} satisfies Prisma.NotificationSelect;

/** Linhas de lotes com stock (pontos e produtos ativos, Organizações ativas). */
const LOT_SELECT = Prisma.sql`
  SELECT l.id, l."organizationId", l."stockPointId", sp.name AS "stockPointName", sp."businessUnitId",
         p.name AS "productName", p.sku, l."lotNumber", l."expiryDate", l.quantity::float8 AS quantity
  FROM stock_lots l
  JOIN stock_points sp ON sp.id = l."stockPointId"
  JOIN products p ON p.id = l."productId"
  JOIN organizations o ON o.id = l."organizationId"
  WHERE l.quantity > 0 AND sp.status = 'ACTIVE' AND p.status = 'ACTIVE' AND o.status = 'ACTIVE'`;

@Injectable()
export class NotificationPrismaRepository implements INotificationRepository {
  constructor(private readonly prisma: PrismaService) {}

  // ─── Envio ─────────────────────────────────────────────────────────────────

  async recipientCandidates(organizationId: string): Promise<RecipientUser[]> {
    const rows = await this.prisma.user.findMany({
      where: { organizationId, status: 'ACTIVE', lockedAt: null, role: { not: 'PLATFORM_ADMIN' } },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        businessUnitId: true,
        allStockPoints: true,
        permissions: true,
        emailNotifications: true,
        emailPreferences: true,
        stockPoints: { select: { stockPointId: true } },
      },
    });
    return rows.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      role: u.role as Role,
      businessUnitId: u.businessUnitId,
      allStockPoints: u.allStockPoints,
      stockPointIds: u.stockPoints.map((s) => s.stockPointId),
      permissions: u.permissions,
      emailNotifications: u.emailNotifications,
      emailPreferences: u.emailPreferences,
    }));
  }

  async pointUnits(organizationId: string, pointIds: string[]): Promise<Map<string, string>> {
    if (!pointIds.length) return new Map();
    const points = await this.prisma.stockPoint.findMany({
      where: { organizationId, id: { in: pointIds } },
      select: { id: true, businessUnitId: true },
    });
    return new Map(points.map((p) => [p.id, p.businessUnitId]));
  }

  async create(rows: NewNotification[]): Promise<void> {
    if (rows.length) await this.prisma.notification.createMany({ data: rows });
  }

  async existingKeys(type: string, entityIds: string[], since?: Date): Promise<Set<string>> {
    if (!entityIds.length) return new Set();
    const rows = await this.prisma.notification.findMany({
      where: { type, entityId: { in: entityIds }, ...(since ? { createdAt: { gte: since } } : {}) },
      select: { userId: true, entityId: true },
    });
    return new Set(rows.map((r) => `${r.userId}|${r.entityId}`));
  }

  // ─── Utilizador ────────────────────────────────────────────────────────────

  async list(f: NotificationListFilter): Promise<{ items: NotificationRow[]; total: number; unread: number }> {
    const where: Prisma.NotificationWhereInput = { userId: f.userId, ...(f.unreadOnly ? { readAt: null } : {}) };
    const [items, total, unread] = await Promise.all([
      this.prisma.notification.findMany({
        where,
        select: NOTIFICATION_SELECT,
        orderBy: { createdAt: 'desc' },
        skip: (f.page - 1) * f.pageSize,
        take: f.pageSize,
      }),
      this.prisma.notification.count({ where }),
      this.unreadCount(f.userId),
    ]);
    return { items, total, unread };
  }

  unreadCount(userId: string): Promise<number> {
    return this.prisma.notification.count({ where: { userId, readAt: null } });
  }

  async markRead(userId: string, id: string): Promise<boolean> {
    const found = await this.prisma.notification.findFirst({ where: { id, userId }, select: { readAt: true } });
    if (!found) return false;
    if (!found.readAt) await this.prisma.notification.update({ where: { id }, data: { readAt: new Date() } });
    return true;
  }

  async markAllRead(userId: string): Promise<number> {
    const { count } = await this.prisma.notification.updateMany({ where: { userId, readAt: null }, data: { readAt: new Date() } });
    return count;
  }

  preferences(userId: string): Promise<UserPreferences | null> {
    return this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, emailNotifications: true, emailPreferences: true },
    });
  }

  async savePreferences(userId: string, emailNotifications: boolean, emailPreferences: Record<string, boolean>): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { emailNotifications, emailPreferences: emailPreferences as Prisma.InputJsonValue },
    });
  }

  // ─── Tarefas agendadas ─────────────────────────────────────────────────────

  async openAlerts(): Promise<AlertDigestRow[]> {
    return this.prisma.$queryRaw<AlertDigestRow[]>`
      SELECT a."organizationId", a."stockPointId", sp.name AS "stockPointName", sp."businessUnitId",
             p.name AS "productName", p.sku, a.level,
             COALESCE(sb.quantity, 0)::float8 AS quantity,
             COALESCE(sb."minStock", p."defaultMinStock")::float8 AS "minStock"
      FROM replenishment_alerts a
      JOIN stock_points sp ON sp.id = a."stockPointId"
      JOIN products p ON p.id = a."productId"
      JOIN organizations o ON o.id = a."organizationId"
      LEFT JOIN stock_balances sb ON sb."stockPointId" = a."stockPointId" AND sb."productId" = a."productId"
      WHERE a.status <> 'CLOSED' AND sp.status = 'ACTIVE' AND p.status = 'ACTIVE' AND o.status = 'ACTIVE'
      ORDER BY sp.name, CASE WHEN a.level = 'OUT' THEN 0 ELSE 1 END, p.name`;
  }

  lotsExpiringWithin(days: number): Promise<LotRow[]> {
    return this.prisma.$queryRaw<LotRow[]>`
      ${LOT_SELECT}
        AND l."expiryDate" BETWEEN CURRENT_DATE AND CURRENT_DATE + ${days}::int
      ORDER BY l."expiryDate", sp.name, p.name`;
  }

  lotsExpiredSince(days: number): Promise<LotRow[]> {
    return this.prisma.$queryRaw<LotRow[]>`
      ${LOT_SELECT}
        AND l."expiryDate" < CURRENT_DATE AND l."expiryDate" >= CURRENT_DATE - ${days}::int
      ORDER BY l."expiryDate", sp.name, p.name`;
  }

  async shippedTransfers(): Promise<ShippedTransferRow[]> {
    const rows = await this.prisma.transfer.findMany({
      where: { status: 'SHIPPED' },
      select: {
        id: true,
        organizationId: true,
        number: true,
        originStockPointId: true,
        destinationStockPointId: true,
        originBusinessUnitId: true,
        destinationBusinessUnitId: true,
        shippedAt: true,
        expectedArrivalDate: true,
        origin: { select: { name: true, businessUnit: { select: { transitAlertDays: true } } } },
        destination: { select: { name: true } },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      organizationId: r.organizationId,
      number: r.number,
      originStockPointId: r.originStockPointId,
      destinationStockPointId: r.destinationStockPointId,
      originName: r.origin.name,
      destinationName: r.destination.name,
      originBusinessUnitId: r.originBusinessUnitId,
      destinationBusinessUnitId: r.destinationBusinessUnitId,
      shippedAt: r.shippedAt,
      expectedArrivalDate: r.expectedArrivalDate,
      transitAlertDays: r.origin.businessUnit.transitAlertDays,
    }));
  }

  async stockOutAlerts(ids: string[]): Promise<StockOutAlertRow[]> {
    if (!ids.length) return [];
    return this.prisma.$queryRaw<StockOutAlertRow[]>`
      SELECT a.id, a."organizationId", a."stockPointId", sp.name AS "stockPointName",
             p.name AS "productName", p.sku, a.level, a.status::text AS status
      FROM replenishment_alerts a
      JOIN stock_points sp ON sp.id = a."stockPointId"
      JOIN products p ON p.id = a."productId"
      WHERE a.id = ANY(${ids}::uuid[])`;
  }

  // ─── Fila de emails ────────────────────────────────────────────────────────

  async listOutbox(f: OutboxFilter): Promise<{ items: OutboxRow[]; total: number }> {
    const where: Prisma.EmailOutboxWhereInput = {
      ...(f.status ? { status: f.status as EmailStatus } : {}),
      ...(f.template ? { template: f.template } : {}),
      ...(f.search
        ? { OR: [{ toAddress: { contains: f.search, mode: 'insensitive' } }, { subject: { contains: f.search, mode: 'insensitive' } }] }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.emailOutbox.findMany({
        where,
        // Nunca selecionar html/text/attachments: podem conter links de redefinição de password.
        select: {
          id: true,
          organizationId: true,
          toAddress: true,
          subject: true,
          template: true,
          status: true,
          attempts: true,
          lastError: true,
          createdAt: true,
          sentAt: true,
        },
        orderBy: { createdAt: 'desc' },
        skip: (f.page - 1) * f.pageSize,
        take: f.pageSize,
      }),
      this.prisma.emailOutbox.count({ where }),
    ]);
    const ids = rows.map((r) => r.id);
    const [withAttachments, orgs] = await Promise.all([
      ids.length
        ? this.prisma.emailOutbox.findMany({ where: { id: { in: ids }, attachments: { not: Prisma.AnyNull } }, select: { id: true } })
        : [],
      this.prisma.organization.findMany({
        where: { id: { in: [...new Set(rows.map((r) => r.organizationId).filter((x): x is string => !!x))] } },
        select: { id: true, name: true },
      }),
    ]);
    const attached = new Set(withAttachments.map((r) => r.id));
    const orgNames = new Map(orgs.map((o) => [o.id, o.name]));
    return {
      items: rows.map((r) => ({
        ...r,
        organizationName: r.organizationId ? (orgNames.get(r.organizationId) ?? null) : null,
        hasAttachments: attached.has(r.id),
      })),
      total,
    };
  }

  async outboxTemplates(): Promise<string[]> {
    const rows = await this.prisma.emailOutbox.findMany({ distinct: ['template'], select: { template: true }, orderBy: { template: 'asc' } });
    return rows.map((r) => r.template);
  }

  async outboxStatus(id: string): Promise<string | null> {
    const row = await this.prisma.emailOutbox.findUnique({ where: { id }, select: { status: true } });
    return row?.status ?? null;
  }

  async resetForResend(id: string): Promise<void> {
    await this.prisma.emailOutbox.update({ where: { id }, data: { status: EmailStatus.PENDING, attempts: 0, lastError: null } });
  }
}
