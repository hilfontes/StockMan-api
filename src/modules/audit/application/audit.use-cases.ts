import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { AuthContext } from '@/shared/domain/auth-context';
import { EntityNotFoundError, InvalidDataError } from '@/shared/domain/errors/domain.error';
import {
  AUDIT_CATEGORIES,
  AUDIT_CATEGORY_LABELS,
  AUDIT_ENTITY_LABELS,
  AUDIT_RESULT_LABELS,
  AUDIT_SEVERITY_LABELS,
  auditActionCatalog,
  auditActionLabel,
  auditCategoryOf,
  auditEntityLabel,
} from '@/shared/infrastructure/audit/audit-catalog';
import { ExportColumn, exportFileName, exportMimeType, exportTable } from '@/shared/infrastructure/export/table-export';
import type { AuditResult, AuditSeverity } from '@/shared/application/ports/audit-log.port';
import { isAuditRowHashValid } from '../domain/audit-chain';
import {
  AUDIT_QUERY_REPOSITORY,
  AuditListRow,
  AuditSearchFilters,
  IAuditQueryRepository,
  entityKey,
} from '../domain/audit-repository.interface';
import { AuditScope, assertCanVerifyAuditChain, resolveAuditScope } from '../domain/audit-scope';
import { formatDateTimeSeconds, nextIsoDay, zonedDayStart } from '../domain/audit-time';
import { AuditChainService } from '../infrastructure/audit-chain.service';
import { AuditFiltersDto, AuditStatsQueryDto, ExportAuditQueryDto, ListAuditQueryDto } from './audit.dtos';

/** Limites de exportação (UC-A05 "Consulta e Exportação" 2) */
export const AUDIT_EXPORT_LIMITS = { CSV: 50_000, PDF: 5_000 } as const;
/** Uma mesma consulta (filtros iguais) só volta a ser registada passado este tempo */
const VIEW_DEDUP_MS = 15 * 60_000;

@Injectable()
export class AuditUseCases {
  private readonly timeZone: string;
  private readonly recentViews = new Map<string, number>();

  constructor(
    @Inject(AUDIT_QUERY_REPOSITORY) private readonly repo: IAuditQueryRepository,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
    private readonly chain: AuditChainService,
    config: ConfigService,
  ) {
    this.timeZone = config.get<string>('APP_TIMEZONE', 'Africa/Luanda');
  }

  // ─── Catálogo (filtros e legendas da interface) ──────────────────────────────

  catalog(actor: AuthContext) {
    resolveAuditScope(actor);
    return {
      actions: auditActionCatalog(),
      categories: AUDIT_CATEGORIES.map((code) => ({ code, label: AUDIT_CATEGORY_LABELS[code] })),
      severities: Object.entries(AUDIT_SEVERITY_LABELS).map(([code, label]) => ({ code, label })),
      results: Object.entries(AUDIT_RESULT_LABELS).map(([code, label]) => ({ code, label })),
      entityTypes: Object.entries(AUDIT_ENTITY_LABELS).map(([code, label]) => ({ code, label })),
      exportLimits: AUDIT_EXPORT_LIMITS,
      timeZone: this.timeZone,
    };
  }

  // ─── Pesquisa ─────────────────────────────────────────────────────────────────

  async list(actor: AuthContext, q: ListAuditQueryDto) {
    const scope = this.scopeFor(actor, q);
    const filters = this.toFilters(q);
    const { items, total } = await this.repo.list(scope, filters, { offset: (q.page - 1) * q.pageSize, limit: q.pageSize });
    // UC-A05 RNF 4.2 — as consultas aos logs também são auditadas (uma vez por conjunto de filtros).
    await this.recordView(actor, { kind: 'SEARCH', filters: this.filterSummary(q), total });
    return { items: await this.decorate(scope, items), total, page: q.page, pageSize: q.pageSize };
  }

  async get(actor: AuthContext, id: string) {
    const scope = resolveAuditScope(actor);
    const row = await this.repo.get(scope, id);
    if (!row) throw new EntityNotFoundError('Registo de auditoria', id);
    await this.recordView(actor, { kind: 'DETAIL', id });
    const names = await this.repo.entityNames(scope, [row]);
    const sealed = row.chainIndex !== null && !!row.hash;
    return {
      id: row.id,
      seq: String(row.seq),
      createdAt: row.createdAt,
      organization: row.organizationId ? { id: row.organizationId, name: row.organizationName } : null,
      user: row.userId || row.userEmail ? { id: row.userId, email: row.userEmail, name: row.userName } : null,
      action: row.action,
      actionLabel: auditActionLabel(row.action),
      category: auditCategoryOf(row.action, row.entityType),
      categoryLabel: AUDIT_CATEGORY_LABELS[auditCategoryOf(row.action, row.entityType)],
      result: row.result,
      severity: row.severity,
      entityType: row.entityType,
      entityLabel: auditEntityLabel(row.entityType),
      entityId: row.entityId,
      entityName: row.entityId ? (names.get(entityKey(row.entityType, row.entityId)) ?? null) : null,
      before: row.before,
      after: row.after,
      details: row.details,
      ip: row.ip,
      userAgent: row.userAgent,
      sessionId: row.sessionId,
      chain: {
        sealed,
        chainIndex: row.chainIndex === null ? null : String(row.chainIndex),
        prevHash: row.prevHash,
        hash: row.hash,
        /** O conteúdo atual da linha corresponde ao hash gravado (null = ainda não selada) */
        hashValid: isAuditRowHashValid(row),
      },
    };
  }

  async stats(actor: AuthContext, q: AuditStatsQueryDto) {
    const scope = this.scopeFor(actor, q);
    const [stats, chain] = await Promise.all([this.repo.stats(scope, new Date()), this.repo.chainStatus()]);
    return { ...stats, chain };
  }

  // ─── Exportação ───────────────────────────────────────────────────────────────

  async export(actor: AuthContext, q: ExportAuditQueryDto): Promise<{ data: Buffer; fileName: string; contentType: string; rows: number; truncated: boolean }> {
    const scope = this.scopeFor(actor, q);
    const filters = this.toFilters(q);
    const limit = AUDIT_EXPORT_LIMITS[q.format];
    const rows = await this.repo.exportRows(scope, filters, limit + 1);
    const truncated = rows.length > limit;
    const items = truncated ? rows.slice(0, limit) : rows;
    const names = await this.repo.entityNames(scope, items);
    const platform = scope.kind === 'PLATFORM';
    const now = new Date();

    const columns: ExportColumn[] = [
      { key: 'createdAt', label: 'Data/Hora', width: 11 },
      ...(platform ? [{ key: 'organization', label: 'Organização', width: 11 }] : []),
      { key: 'user', label: 'Utilizador', width: 16 },
      { key: 'action', label: 'Ação', width: 18 },
      { key: 'category', label: 'Categoria', width: 9 },
      { key: 'result', label: 'Resultado', width: 7 },
      { key: 'severity', label: 'Criticidade', width: 7 },
      { key: 'entity', label: 'Entidade', width: 16 },
      { key: 'ip', label: 'IP', width: 9 },
    ];
    if (q.format === 'CSV') {
      columns.push(
        { key: 'actionCode', label: 'Código da ação' },
        { key: 'entityId', label: 'ID da entidade' },
        { key: 'userAgent', label: 'User-Agent' },
        { key: 'sessionId', label: 'Sessão' },
        { key: 'details', label: 'Detalhes' },
        { key: 'id', label: 'ID do registo' },
        { key: 'chainIndex', label: 'Índice na cadeia' },
        { key: 'hash', label: 'Hash' },
      );
    }

    const data = await exportTable(
      {
        title: platform ? 'Auditoria da Plataforma' : 'Trilha de Auditoria',
        subtitle: 'Registo imutável de eventos (UC-A05)',
        meta: [
          { label: 'Âmbito', value: await this.scopeLabel(scope) },
          { label: 'Filtros', value: this.describeFilters(q) },
          { label: 'Registos', value: `${items.length}${truncated ? ` (limitado a ${limit})` : ''}` },
          { label: 'Gerado em', value: `${formatDateTimeSeconds(now, this.timeZone)} (${this.timeZone})` },
          { label: 'Gerado por', value: `${actor.name} <${actor.email}>` },
        ],
        columns,
        rows: items.map((r) => ({
          createdAt: formatDateTimeSeconds(r.createdAt, this.timeZone),
          organization: r.organizationName ?? (r.organizationId ? r.organizationId : 'Plataforma'),
          user: r.userName ? `${r.userName} (${r.userEmail ?? '—'})` : (r.userEmail ?? 'Sistema'),
          action: auditActionLabel(r.action),
          actionCode: r.action,
          category: AUDIT_CATEGORY_LABELS[auditCategoryOf(r.action, r.entityType)],
          result: AUDIT_RESULT_LABELS[r.result as AuditResult] ?? r.result,
          severity: AUDIT_SEVERITY_LABELS[r.severity as AuditSeverity] ?? r.severity,
          entity: this.entityText(r, names),
          entityId: r.entityId,
          ip: r.ip,
          userAgent: r.userAgent,
          sessionId: r.sessionId,
          details: r.details === null || r.details === undefined ? '' : JSON.stringify(r.details).slice(0, 2000),
          id: r.id,
          chainIndex: r.chainIndex,
          hash: r.hash,
        })),
        orientation: 'landscape',
        timeZone: this.timeZone,
        notes: [
          ...(truncated ? [`Resultado limitado a ${limit} registos (os mais recentes). Refine os filtros para exportar o restante.`] : []),
          'Hora local no fuso indicado. A integridade dos registos é garantida por uma cadeia de hashes SHA-256.',
        ],
      },
      q.format,
    );

    await this.audit.record({
      organizationId: actor.organizationId,
      userId: actor.userId,
      action: 'AUDIT_EXPORTED',
      entityType: 'AuditLog',
      details: { format: q.format, rows: items.length, truncated, filters: this.filterSummary(q) },
    });
    return { data, fileName: exportFileName(platform ? 'auditoria-plataforma' : 'auditoria', q.format, now), contentType: exportMimeType(q.format), rows: items.length, truncated };
  }

  // ─── Integridade ──────────────────────────────────────────────────────────────

  async verify(actor: AuthContext) {
    assertCanVerifyAuditChain(actor);
    const result = await this.chain.verify();
    await this.audit.record({
      organizationId: actor.organizationId,
      userId: actor.userId,
      action: result.ok ? 'AUDIT_CHAIN_VERIFIED' : 'AUDIT_CHAIN_BROKEN',
      entityType: 'AuditLog',
      details: {
        checked: result.checked,
        sealedNow: result.sealedNow,
        unsealed: result.unsealed,
        lastIndex: result.lastIndex,
        lastHash: result.lastHash,
        broken: result.broken,
      },
    });
    return result;
  }

  // ─── Auxiliares ───────────────────────────────────────────────────────────────

  private scopeFor(actor: AuthContext, q: { businessUnitId?: string; organizationId?: string }): AuditScope {
    const organizationId = q.organizationId === undefined ? undefined : q.organizationId === 'PLATFORM' ? null : q.organizationId;
    return resolveAuditScope(actor, { organizationId, businessUnitId: q.businessUnitId });
  }

  private toFilters(q: AuditFiltersDto): AuditSearchFilters {
    if (q.from && q.to && q.from > q.to) throw new InvalidDataError('A data inicial não pode ser posterior à data final', 'INVALID_PERIOD');
    return {
      from: q.from ? zonedDayStart(q.from, this.timeZone) : undefined,
      to: q.to ? zonedDayStart(nextIsoDay(q.to), this.timeZone) : undefined,
      userId: q.userId,
      user: q.user,
      actions: q.action,
      categories: q.category,
      result: q.result,
      severities: q.severity,
      entityType: q.entityType,
      entityId: q.entityId,
      ip: q.ip,
      search: q.search,
    };
  }

  private filterSummary(q: AuditFiltersDto): Record<string, unknown> {
    const keys: Array<keyof AuditFiltersDto> = [
      'from',
      'to',
      'userId',
      'user',
      'action',
      'category',
      'result',
      'severity',
      'entityType',
      'entityId',
      'ip',
      'search',
      'businessUnitId',
      'organizationId',
    ];
    return Object.fromEntries(keys.filter((k) => q[k] !== undefined && q[k] !== '').map((k) => [k, q[k]]));
  }

  private describeFilters(q: AuditFiltersDto): string {
    const parts: string[] = [];
    if (q.from || q.to) parts.push(`Período: ${q.from ?? '…'} a ${q.to ?? '…'}`);
    if (q.user) parts.push(`Utilizador: ${q.user}`);
    if (q.userId) parts.push(`Utilizador (id): ${q.userId}`);
    if (q.action?.length) parts.push(`Ação: ${q.action.map(auditActionLabel).join(', ')}`);
    if (q.category?.length) parts.push(`Categoria: ${q.category.map((c) => AUDIT_CATEGORY_LABELS[c]).join(', ')}`);
    if (q.result) parts.push(`Resultado: ${AUDIT_RESULT_LABELS[q.result]}`);
    if (q.severity?.length) parts.push(`Criticidade: ${q.severity.map((s) => AUDIT_SEVERITY_LABELS[s]).join(', ')}`);
    if (q.entityType) parts.push(`Entidade: ${auditEntityLabel(q.entityType)}${q.entityId ? ` ${q.entityId}` : ''}`);
    else if (q.entityId) parts.push(`Entidade: ${q.entityId}`);
    if (q.ip) parts.push(`IP: ${q.ip}`);
    if (q.search) parts.push(`Pesquisa: "${q.search}"`);
    return parts.length ? parts.join(' · ') : 'Sem filtros';
  }

  private async scopeLabel(scope: AuditScope): Promise<string> {
    switch (scope.kind) {
      case 'PLATFORM':
        if (scope.organizationId === null) return 'Plataforma (eventos sem Organização)';
        if (scope.organizationId) return `Plataforma · ${(await this.repo.organizationName(scope.organizationId)) ?? scope.organizationId}`;
        return 'Plataforma (todas as Organizações)';
      case 'ORGANIZATION':
        return (await this.repo.organizationName(scope.organizationId)) ?? 'Organização';
      case 'BUSINESS_UNIT': {
        const [org, bu] = await Promise.all([this.repo.organizationName(scope.organizationId), this.repo.businessUnitName(scope.organizationId, scope.businessUnitId)]);
        return `${org ?? 'Organização'} › ${bu ?? 'Unidade de Negócio'}`;
      }
    }
  }

  private entityText(r: AuditListRow, names: Map<string, string>): string {
    const label = auditEntityLabel(r.entityType);
    if (!r.entityId) return label;
    return `${label} ${names.get(entityKey(r.entityType, r.entityId)) ?? r.entityId}`;
  }

  private async decorate(scope: AuditScope, items: AuditListRow[]) {
    const names = await this.repo.entityNames(scope, items);
    return items.map((r) => {
      const category = auditCategoryOf(r.action, r.entityType);
      return {
        id: r.id,
        createdAt: r.createdAt,
        organization: r.organizationId ? { id: r.organizationId, name: r.organizationName } : null,
        user: r.userId || r.userEmail ? { id: r.userId, email: r.userEmail, name: r.userName } : null,
        action: r.action,
        actionLabel: auditActionLabel(r.action),
        category,
        categoryLabel: AUDIT_CATEGORY_LABELS[category],
        result: r.result,
        severity: r.severity,
        entityType: r.entityType,
        entityLabel: auditEntityLabel(r.entityType),
        entityId: r.entityId,
        entityName: r.entityId ? (names.get(entityKey(r.entityType, r.entityId)) ?? null) : null,
        ip: r.ip,
        sealed: r.sealed,
      };
    });
  }

  /** Regista AUDIT_VIEWED sem inundar a trilha: uma vez por utilizador e consulta a cada 15 minutos. */
  private async recordView(actor: AuthContext, view: { kind: 'SEARCH'; filters: Record<string, unknown>; total: number } | { kind: 'DETAIL'; id: string }) {
    const key = `${actor.userId}|${view.kind === 'DETAIL' ? view.id : JSON.stringify(view.filters)}`;
    const now = Date.now();
    const seen = this.recentViews.get(key);
    if (seen !== undefined && now - seen < VIEW_DEDUP_MS) return;
    this.recentViews.set(key, now);
    if (this.recentViews.size > 5_000) {
      for (const [k, at] of this.recentViews) if (now - at >= VIEW_DEDUP_MS) this.recentViews.delete(k);
    }
    await this.audit.record({
      organizationId: actor.organizationId,
      userId: actor.userId,
      action: 'AUDIT_VIEWED',
      entityType: 'AuditLog',
      entityId: view.kind === 'DETAIL' ? view.id : null,
      details: view.kind === 'DETAIL' ? { view: 'detail' } : { view: 'search', filters: view.filters, results: view.total },
    });
  }
}
