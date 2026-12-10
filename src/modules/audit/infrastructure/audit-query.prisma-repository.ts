import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@/shared/infrastructure/database/prisma.service';
import {
  AUDIT_ENTITY_LABELS,
  AuditCategory,
  actionsMatchingLabel,
  actionsWithExplicitCategory,
  entityCategoryMap,
} from '@/shared/infrastructure/audit/audit-catalog';
import {
  AuditChainStatus,
  AuditDetailRow,
  AuditExportRow,
  AuditListRow,
  AuditSearchFilters,
  AuditStatsData,
  IAuditQueryRepository,
  entityKey,
} from '../domain/audit-repository.interface';
import { AuditScope, PLATFORM_VISIBLE_CATEGORIES } from '../domain/audit-scope';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Instante UTC → timestamp sem fuso (as colunas DateTime do Prisma guardam UTC). */
const ts = (d: Date) => Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
/** Data/hora da coluna em ISO UTC (evita depender do fuso da sessão da base de dados). */
const isoOf = (column: Prisma.Sql) => Prisma.sql`to_char(${column}, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const likeEscape = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Condição SQL "a categoria do evento está em …" (mesma regra que auditCategoryOf). */
export function categorySql(categories: readonly AuditCategory[]): Prisma.Sql {
  const explicit = actionsWithExplicitCategory();
  const known = explicit.map((e) => e.action);
  const entityMap = entityCategoryMap();
  const parts: Prisma.Sql[] = [];
  const actions = explicit.filter((e) => categories.includes(e.category)).map((e) => e.action);
  if (actions.length) parts.push(Prisma.sql`a.action IN (${Prisma.join(actions)})`);
  const entities = Object.entries(entityMap)
    .filter(([, c]) => categories.includes(c))
    .map(([e]) => e);
  if (entities.length) parts.push(Prisma.sql`(a."entityType" IN (${Prisma.join(entities)}) AND a.action NOT IN (${Prisma.join(known)}))`);
  if (categories.includes('OTHER')) {
    parts.push(Prisma.sql`(a.action NOT IN (${Prisma.join(known)}) AND a."entityType" NOT IN (${Prisma.join(Object.keys(entityMap))}))`);
  }
  return parts.length ? Prisma.sql`(${Prisma.join(parts, ' OR ')})` : Prisma.sql`FALSE`;
}

/** Eventos de uma UN: feitos por utilizadores da UN ou sobre entidades da UN (ver audit-scope.ts). */
function businessUnitSql(businessUnitId: string): Prisma.Sql {
  const bu = Prisma.sql`${businessUnitId}::uuid`;
  const points = Prisma.sql`SELECT sp.id FROM stock_points sp WHERE sp."businessUnitId" = ${bu}`;
  const byBu = (table: string) => Prisma.sql`SELECT x.id::text FROM ${Prisma.raw(table)} x WHERE x."businessUnitId" = ${bu}`;
  return Prisma.sql`(
    a."userId" IN (SELECT u.id FROM users u WHERE u."businessUnitId" = ${bu})
    OR (a."entityType" = 'BusinessUnit' AND a."entityId" = ${businessUnitId})
    OR (a."entityType" = 'StockPoint' AND a."entityId" IN (SELECT sp.id::text FROM stock_points sp WHERE sp."businessUnitId" = ${bu}))
    OR (a."entityType" = 'User' AND a."entityId" IN (SELECT u.id::text FROM users u WHERE u."businessUnitId" = ${bu}))
    OR (a."entityType" = 'Transfer' AND a."entityId" IN (
      SELECT t.id::text FROM transfers t WHERE t."originStockPointId" IN (${points}) OR t."destinationStockPointId" IN (${points})))
    OR (a."entityType" = 'Requisition' AND a."entityId" IN (
      SELECT r.id::text FROM requisitions r WHERE r."requestingStockPointId" IN (${points}) OR r."supplyingStockPointId" IN (${points})))
    OR (a."entityType" = 'Adjustment' AND a."entityId" IN (${byBu('adjustments')}))
    OR (a."entityType" = 'Inventory' AND a."entityId" IN (${byBu('inventories')}))
    OR (a."entityType" = 'SupplierReceipt' AND a."entityId" IN (${byBu('supplier_receipts')}))
    OR (a."entityType" = 'SupplierReturn' AND a."entityId" IN (${byBu('supplier_returns')}))
    OR (a."entityType" = 'StockLot' AND a."entityId" IN (SELECT l.id::text FROM stock_lots l WHERE l."stockPointId" IN (${points})))
  )`;
}

export function scopeSql(scope: AuditScope): Prisma.Sql {
  switch (scope.kind) {
    case 'PLATFORM': {
      const visible = Prisma.sql`(a."organizationId" IS NULL OR ${categorySql(PLATFORM_VISIBLE_CATEGORIES)})`;
      if (scope.organizationId === null) return Prisma.sql`a."organizationId" IS NULL`;
      if (scope.organizationId) return Prisma.sql`a."organizationId" = ${scope.organizationId}::uuid AND ${visible}`;
      return visible;
    }
    case 'ORGANIZATION':
      return Prisma.sql`a."organizationId" = ${scope.organizationId}::uuid`;
    case 'BUSINESS_UNIT':
      return Prisma.sql`a."organizationId" = ${scope.organizationId}::uuid AND ${businessUnitSql(scope.businessUnitId)}`;
  }
}

function filtersSql(filters: AuditSearchFilters): Prisma.Sql[] {
  const c: Prisma.Sql[] = [];
  if (filters.from) c.push(Prisma.sql`a."createdAt" >= ${ts(filters.from)}`);
  if (filters.to) c.push(Prisma.sql`a."createdAt" < ${ts(filters.to)}`);
  if (filters.userId) c.push(Prisma.sql`a."userId" = ${filters.userId}::uuid`);
  if (filters.user) {
    const p = `%${likeEscape(filters.user)}%`;
    c.push(Prisma.sql`(a."userEmail" ILIKE ${p} OR u.name ILIKE ${p})`);
  }
  if (filters.actions?.length) c.push(Prisma.sql`a.action IN (${Prisma.join(filters.actions)})`);
  if (filters.categories?.length) c.push(categorySql(filters.categories));
  if (filters.result) c.push(Prisma.sql`a.result = ${filters.result}`);
  if (filters.severities?.length) c.push(Prisma.sql`a.severity IN (${Prisma.join(filters.severities)})`);
  if (filters.entityType) c.push(Prisma.sql`a."entityType" = ${filters.entityType}`);
  if (filters.entityId) c.push(Prisma.sql`a."entityId" = ${filters.entityId}`);
  if (filters.ip) c.push(Prisma.sql`a.ip LIKE ${`${likeEscape(filters.ip)}%`}`);
  if (filters.search) {
    const p = `%${likeEscape(filters.search)}%`;
    const or: Prisma.Sql[] = [
      Prisma.sql`a.action ILIKE ${p}`,
      Prisma.sql`a."entityType" ILIKE ${p}`,
      Prisma.sql`a."entityId" ILIKE ${p}`,
      Prisma.sql`a."userEmail" ILIKE ${p}`,
      Prisma.sql`u.name ILIKE ${p}`,
      Prisma.sql`a.ip ILIKE ${p}`,
      Prisma.sql`a.details::text ILIKE ${p}`,
      Prisma.sql`a.before::text ILIKE ${p}`,
      Prisma.sql`a.after::text ILIKE ${p}`,
    ];
    const actions = actionsMatchingLabel(filters.search);
    if (actions.length) or.push(Prisma.sql`a.action IN (${Prisma.join(actions)})`);
    const needle = filters.search.toLowerCase();
    const entities = Object.entries(AUDIT_ENTITY_LABELS)
      .filter(([, label]) => needle.length >= 3 && label.toLowerCase().includes(needle))
      .map(([type]) => type);
    if (entities.length) or.push(Prisma.sql`a."entityType" IN (${Prisma.join(entities)})`);
    c.push(Prisma.sql`(${Prisma.join(or, ' OR ')})`);
  }
  return c;
}

interface RawListRow {
  id: string;
  seq: string;
  createdAt: string;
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

interface RawExportRow extends RawListRow {
  userAgent: string | null;
  sessionId: string | null;
  details: unknown;
  chainIndex: string | null;
  hash: string | null;
}

const LIST_COLUMNS = Prisma.sql`
  a.id::text AS id, a.seq::text AS seq, ${isoOf(Prisma.sql`a."createdAt"`)} AS "createdAt",
  a."organizationId"::text AS "organizationId", o.name AS "organizationName",
  a."userId"::text AS "userId", a."userEmail", u.name AS "userName",
  a.action, a.result, a.severity, a."entityType", a."entityId", a.ip, (a.hash IS NOT NULL) AS sealed`;

const FROM = Prisma.sql`FROM audit_logs a
  LEFT JOIN users u ON u.id = a."userId"
  LEFT JOIN organizations o ON o.id = a."organizationId"`;

const toListRow = (r: RawListRow): AuditListRow => ({ ...r, createdAt: new Date(r.createdAt) });

@Injectable()
export class AuditQueryPrismaRepository implements IAuditQueryRepository {
  constructor(private readonly prisma: PrismaService) {}

  private where(scope: AuditScope, filters: AuditSearchFilters): Prisma.Sql {
    return Prisma.join([scopeSql(scope), ...filtersSql(filters)], ' AND ');
  }

  async list(scope: AuditScope, filters: AuditSearchFilters, page: { offset: number; limit: number }) {
    const where = this.where(scope, filters);
    const [rows, count] = await Promise.all([
      this.prisma.$queryRaw<RawListRow[]>`SELECT ${LIST_COLUMNS} ${FROM} WHERE ${where}
        ORDER BY a."createdAt" DESC, a.seq DESC OFFSET ${page.offset} LIMIT ${page.limit}`,
      this.prisma.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total ${FROM} WHERE ${where}`,
    ]);
    return { items: rows.map(toListRow), total: count[0]?.total ?? 0 };
  }

  async exportRows(scope: AuditScope, filters: AuditSearchFilters, limit: number): Promise<AuditExportRow[]> {
    const rows = await this.prisma.$queryRaw<RawExportRow[]>`SELECT ${LIST_COLUMNS},
        a."userAgent", a."sessionId"::text AS "sessionId", a.details, a."chainIndex"::text AS "chainIndex", a.hash
      ${FROM} WHERE ${this.where(scope, filters)}
      ORDER BY a."createdAt" DESC, a.seq DESC LIMIT ${limit}`;
    return rows.map((r) => ({ ...r, createdAt: new Date(r.createdAt) }));
  }

  async get(scope: AuditScope, id: string): Promise<AuditDetailRow | null> {
    // Visibilidade verificada em SQL com as mesmas regras da lista; os dados vêm do cliente
    // Prisma (mesma leitura que a selagem usa para calcular o hash).
    const visible = await this.prisma.$queryRaw<{ id: string }[]>`SELECT a.id::text AS id ${FROM}
      WHERE a.id = ${id}::uuid AND ${scopeSql(scope)}`;
    if (visible.length === 0) return null;
    const row = await this.prisma.auditLog.findUnique({ where: { id } });
    if (!row) return null;
    const [user, organization] = await Promise.all([
      row.userId ? this.prisma.user.findUnique({ where: { id: row.userId }, select: { name: true } }) : null,
      row.organizationId ? this.prisma.organization.findUnique({ where: { id: row.organizationId }, select: { name: true } }) : null,
    ]);
    return { ...row, userName: user?.name ?? null, organizationName: organization?.name ?? null };
  }

  async stats(scope: AuditScope, now: Date): Promise<AuditStatsData> {
    const where = scopeSql(scope);
    const day = new Date(now.getTime() - 24 * 3600_000);
    const week = new Date(now.getTime() - 7 * 24 * 3600_000);
    const [logins, counts] = await Promise.all([
      this.prisma.$queryRaw<Array<{ id: string; createdAt: string; userId: string | null; userEmail: string | null; userName: string | null; ip: string | null; userAgent: string | null }>>`
        SELECT a.id::text AS id, ${isoOf(Prisma.sql`a."createdAt"`)} AS "createdAt", a."userId"::text AS "userId", a."userEmail",
          u.name AS "userName", a.ip, a."userAgent"
        ${FROM} WHERE ${where} AND a.action = 'LOGIN_SUCCEEDED'
        ORDER BY a."createdAt" DESC, a.seq DESC LIMIT 8`,
      this.prisma.$queryRaw<Array<{ events: number; failed: number; loginFailures: number; highCritical: number }>>`
        SELECT
          count(*) FILTER (WHERE a."createdAt" >= ${ts(day)})::int AS events,
          count(*) FILTER (WHERE a."createdAt" >= ${ts(day)} AND a.result = 'FAILED')::int AS failed,
          count(*) FILTER (WHERE a."createdAt" >= ${ts(day)} AND a.action IN ('LOGIN_FAILED', 'TWO_FACTOR_FAILED'))::int AS "loginFailures",
          count(*) FILTER (WHERE a.severity IN ('HIGH', 'CRITICAL'))::int AS "highCritical"
        ${FROM} WHERE ${where} AND a."createdAt" >= ${ts(week)}`,
    ]);
    const c = counts[0];
    return {
      lastLogins: logins.map((l) => ({ ...l, createdAt: new Date(l.createdAt) })),
      eventsLast24h: c?.events ?? 0,
      failedLast24h: c?.failed ?? 0,
      loginFailuresLast24h: c?.loginFailures ?? 0,
      highCriticalLast7d: c?.highCritical ?? 0,
    };
  }

  async chainStatus(): Promise<AuditChainStatus> {
    const [sealed, unsealed, last] = await Promise.all([
      this.prisma.auditLog.count({ where: { chainIndex: { not: null } } }),
      this.prisma.auditLog.count({ where: { chainIndex: null } }),
      this.prisma.auditLog.findFirst({
        where: { action: { in: ['AUDIT_CHAIN_VERIFIED', 'AUDIT_CHAIN_BROKEN'] } },
        orderBy: [{ createdAt: 'desc' }, { seq: 'desc' }],
        select: { createdAt: true, action: true, userEmail: true },
      }),
    ]);
    return {
      sealed,
      unsealed,
      lastVerification: last ? { at: last.createdAt, ok: last.action === 'AUDIT_CHAIN_VERIFIED', userEmail: last.userEmail } : null,
    };
  }

  async entityNames(scope: AuditScope, refs: Array<{ entityType: string; entityId: string | null }>): Promise<Map<string, string>> {
    const byType = new Map<string, string[]>();
    for (const r of refs) {
      if (!r.entityId || !UUID.test(r.entityId)) continue;
      const list = byType.get(r.entityType) ?? [];
      if (!list.includes(r.entityId)) list.push(r.entityId);
      byType.set(r.entityType, list);
    }
    const names = new Map<string, string>();
    const put = (type: string, rows: Array<{ id: string; name: string | null }>) => {
      for (const row of rows) if (row.name) names.set(entityKey(type, row.id), row.name);
    };
    // Na plataforma só se resolvem nomes de Organizações e utilizadores (sem dados operacionais).
    const platform = scope.kind === 'PLATFORM';
    const org = platform ? undefined : scope.organizationId;
    const orgWhere = <T extends object>(where: T) => ({ ...where, ...(org ? { organizationId: org } : {}) });
    const draft = (n: string | null) => n ?? 'Rascunho';

    await Promise.all(
      [...byType.entries()].map(async ([type, ids]) => {
        const id = { in: ids };
        switch (type) {
          case 'Organization':
            if (platform) put(type, await this.prisma.organization.findMany({ where: { id }, select: { id: true, name: true } }));
            return;
          case 'User':
            put(type, await this.prisma.user.findMany({ where: orgWhere({ id }), select: { id: true, name: true } }));
            return;
        }
        if (platform) return;
        switch (type) {
          case 'BusinessUnit':
            return put(type, await this.prisma.businessUnit.findMany({ where: orgWhere({ id }), select: { id: true, name: true } }));
          case 'StockPoint':
            return put(type, await this.prisma.stockPoint.findMany({ where: orgWhere({ id }), select: { id: true, name: true } }));
          case 'Category':
            return put(type, await this.prisma.category.findMany({ where: orgWhere({ id }), select: { id: true, name: true } }));
          case 'Supplier':
            return put(type, await this.prisma.supplier.findMany({ where: orgWhere({ id }), select: { id: true, name: true } }));
          case 'UnitOfMeasure':
            return put(type, await this.prisma.unitOfMeasure.findMany({ where: orgWhere({ id }), select: { id: true, name: true } }));
          case 'Product': {
            const rows = await this.prisma.product.findMany({ where: orgWhere({ id }), select: { id: true, sku: true, name: true } });
            return put(type, rows.map((r) => ({ id: r.id, name: `${r.sku} · ${r.name}` })));
          }
          case 'StockLot': {
            const rows = await this.prisma.stockLot.findMany({ where: orgWhere({ id }), select: { id: true, lotNumber: true } });
            return put(type, rows.map((r) => ({ id: r.id, name: `Lote ${r.lotNumber}` })));
          }
          case 'Transfer': {
            const rows = await this.prisma.transfer.findMany({ where: orgWhere({ id }), select: { id: true, number: true } });
            return put(type, rows.map((r) => ({ id: r.id, name: draft(r.number) })));
          }
          case 'Requisition': {
            const rows = await this.prisma.requisition.findMany({ where: orgWhere({ id }), select: { id: true, number: true } });
            return put(type, rows.map((r) => ({ id: r.id, name: draft(r.number) })));
          }
          case 'SupplierReceipt': {
            const rows = await this.prisma.supplierReceipt.findMany({ where: orgWhere({ id }), select: { id: true, number: true } });
            return put(type, rows.map((r) => ({ id: r.id, name: draft(r.number) })));
          }
          case 'SupplierReturn': {
            const rows = await this.prisma.supplierReturn.findMany({ where: orgWhere({ id }), select: { id: true, number: true } });
            return put(type, rows.map((r) => ({ id: r.id, name: draft(r.number) })));
          }
          case 'Inventory': {
            const rows = await this.prisma.inventory.findMany({ where: orgWhere({ id }), select: { id: true, number: true } });
            return put(type, rows.map((r) => ({ id: r.id, name: draft(r.number) })));
          }
          case 'Adjustment': {
            const rows = await this.prisma.adjustment.findMany({ where: orgWhere({ id }), select: { id: true, number: true } });
            return put(type, rows.map((r) => ({ id: r.id, name: draft(r.number) })));
          }
        }
      }),
    );
    return names;
  }

  async organizationName(id: string): Promise<string | null> {
    if (!UUID.test(id)) return null;
    return (await this.prisma.organization.findUnique({ where: { id }, select: { name: true } }))?.name ?? null;
  }

  async businessUnitName(organizationId: string, id: string): Promise<string | null> {
    if (!UUID.test(id)) return null;
    return (await this.prisma.businessUnit.findFirst({ where: { id, organizationId }, select: { name: true } }))?.name ?? null;
  }
}
