import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { IStockPointScope, STOCK_POINT_SCOPE } from '@/shared/application/ports/stock-point-scope.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext, Role } from '@/shared/domain/auth-context';
import { AccessDeniedError, EntityNotFoundError, InvalidDataError } from '@/shared/domain/errors/domain.error';
import { PrismaService } from '@/shared/infrastructure/database/prisma.service';
import {
  exportFileName,
  exportMimeType,
  exportTable,
  type ExportFormat,
  type ExportTable,
} from '@/shared/infrastructure/export/table-export';
import { REPORT_DEFINITIONS } from '../definitions';
import {
  REPORT_GROUP_BY_LABELS,
  REPORT_THEME_LABELS,
  type ReportDefinition,
  type ReportFilters,
  type ReportFilterSpec,
  type ReportResult,
  type ReportScope,
  type ReportTheme,
} from '../domain/report-definition';
import { computeTotals, EXPORT_ROW_LIMIT, normalizeFilters, SCREEN_ROW_LIMIT } from '../domain/report-filters';
import { intersectScope } from '../domain/report-scope';
import { formatDateTimePt, formatDayPt, todayIn } from '../domain/report-time';

/** Perfis de Organização com acesso aos relatórios (o Administrador da Plataforma não tem acesso). */
export const ORGANIZATION_ROLES: Role[] = ['SUPER_ADMIN', 'BU_ADMIN', 'STOCK_MANAGER', 'WAREHOUSE_OPERATOR', 'VIEWER'];

export interface ReportCatalogEntry {
  key: string;
  theme: ReportTheme;
  themeLabel: string;
  title: string;
  description: string;
  filters: ReportFilterSpec;
  groupByLabels: Record<string, string>;
  favorite: boolean;
}

export interface ReportMetaLine {
  label: string;
  value: string;
}

export interface ReportExecution {
  definition: ReportDefinition;
  filters: ReportFilters;
  scope: ReportScope;
  result: ReportResult;
  truncated: boolean;
  rowLimit: number;
  meta: {
    generatedAt: string;
    generatedBy: string;
    organizationName: string;
    businessUnits: string;
    lines: ReportMetaLine[];
    currency: string;
    timeZone: string;
  };
}

export interface ReportRunResponse {
  report: ReportCatalogEntry;
  filters: ReportFilters;
  result: ReportResult;
  truncated: boolean;
  rowCount: number;
  rowLimit: number;
  meta: ReportExecution['meta'];
}

export interface ReportFile {
  data: Buffer;
  fileName: string;
  contentType: string;
  rows: number;
}

/** Chaves aceites nos filtros guardados (vistas e agendamentos). */
const FILTER_KEYS = ['businessUnitIds', 'stockPointIds', 'from', 'to', 'date', 'periodDays', 'categoryIds', 'productIds', 'supplierIds', 'groupBy', 'params'] as const;

export function sanitizeFilterInput(input: unknown): Record<string, unknown> {
  const source = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const out: Record<string, unknown> = {};
  for (const key of FILTER_KEYS) {
    const value = source[key];
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value) && !value.length) continue;
    out[key] = value;
  }
  return out;
}

/**
 * UC-S12 — Relatórios: catálogo, execução (ecrã, exportação, agendamento), visibilidade,
 * limites de linhas, auditoria e exportação PDF/Excel/CSV. As definições são puras
 * (definitions/<tema>) e recebem sempre o âmbito já resolvido.
 */
@Injectable()
export class ReportsService {
  readonly timeZone: string;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(STOCK_POINT_SCOPE) private readonly pointScope: IStockPointScope,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
    config: ConfigService,
  ) {
    this.timeZone = config.get<string>('APP_TIMEZONE') ?? 'Africa/Luanda';
  }

  // ─── Catálogo ──────────────────────────────────────────────────────────────

  definitions(): ReportDefinition[] {
    return REPORT_DEFINITIONS;
  }

  canAccess(actor: AuthContext, def: ReportDefinition): boolean {
    if (!actor.organizationId) return false;
    if (!(def.roles ?? ORGANIZATION_ROLES).includes(actor.role)) return false;
    return !def.permission || actor.role === 'SUPER_ADMIN' || actor.permissions.includes(def.permission);
  }

  /** Definição visível ao utilizador (404 se não existir; 403 sem acesso). */
  definitionFor(actor: AuthContext, key: string): ReportDefinition {
    AccessPolicy.organizationOf(actor);
    const def = REPORT_DEFINITIONS.find((d) => d.key === key);
    if (!def) throw new EntityNotFoundError('Relatório', key);
    if (!this.canAccess(actor, def)) throw new AccessDeniedError('Não tem acesso a este relatório');
    return def;
  }

  entry(def: ReportDefinition, favorite = false): ReportCatalogEntry {
    const groupByLabels: Record<string, string> = {};
    for (const g of def.filters.groupBy?.options ?? []) groupByLabels[g] = REPORT_GROUP_BY_LABELS[g];
    return {
      key: def.key,
      theme: def.theme,
      themeLabel: REPORT_THEME_LABELS[def.theme],
      title: def.title,
      description: def.description,
      filters: def.filters,
      groupByLabels,
      favorite,
    };
  }

  async catalog(actor: AuthContext): Promise<ReportCatalogEntry[]> {
    AccessPolicy.organizationOf(actor);
    const favorites = new Set(
      (await this.prisma.reportFavorite.findMany({ where: { userId: actor.userId }, select: { reportKey: true } })).map((f) => f.reportKey),
    );
    return REPORT_DEFINITIONS.filter((d) => this.canAccess(actor, d)).map((d) => this.entry(d, favorites.has(d.key)));
  }

  async detail(actor: AuthContext, key: string): Promise<ReportCatalogEntry & { today: string }> {
    const def = this.definitionFor(actor, key);
    const favorite = await this.prisma.reportFavorite.findUnique({ where: { userId_reportKey: { userId: actor.userId, reportKey: key } } });
    return { ...this.entry(def, !!favorite), today: todayIn(this.timeZone) };
  }

  async setFavorite(actor: AuthContext, key: string, favorite: boolean): Promise<{ favorite: boolean }> {
    this.definitionFor(actor, key);
    if (favorite) {
      await this.prisma.reportFavorite.upsert({
        where: { userId_reportKey: { userId: actor.userId, reportKey: key } },
        create: { userId: actor.userId, reportKey: key },
        update: {},
      });
    } else {
      await this.prisma.reportFavorite.deleteMany({ where: { userId: actor.userId, reportKey: key } });
    }
    return { favorite };
  }

  // ─── Execução ──────────────────────────────────────────────────────────────

  /** Resolve a visibilidade: pontos do utilizador ∩ filtros UN/ponto (nunca entre Organizações). */
  async resolveScope(actor: AuthContext, filters: ReportFilters, def: ReportDefinition): Promise<ReportScope> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const visibleIds = await this.pointScope.resolve(actor, {});
    const visible = await this.prisma.stockPoint.findMany({
      where: { organizationId, id: { in: visibleIds } },
      select: { id: true, businessUnitId: true },
    });
    const { stockPointIds, businessUnitIds } = intersectScope(
      visible,
      { businessUnitIds: filters.businessUnitIds, stockPointIds: filters.stockPointIds },
      { seesAllBusinessUnits: AccessPolicy.seesAllBusinessUnits(actor), businessUnitId: actor.businessUnitId },
    );
    if (def.filters.singleStockPoint && stockPointIds.length !== 1) {
      throw new InvalidDataError('Escolha um único ponto de stock para este relatório', 'INVALID_REPORT_FILTERS');
    }
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { currency: true } });
    return {
      organizationId,
      stockPointIds,
      businessUnitIds,
      currency: org.currency,
      timeZone: this.timeZone,
      today: todayIn(this.timeZone),
      userId: actor.userId,
      role: actor.role,
    };
  }

  /** Valida que categorias/produtos/fornecedores pertencem à Organização e expande as subcategorias. */
  private async resolveReferences(organizationId: string, filters: ReportFilters) {
    const [categories, products, suppliers] = await Promise.all([
      filters.categoryIds?.length
        ? this.prisma.category.findMany({ where: { organizationId, OR: [{ id: { in: filters.categoryIds } }, { parentId: { in: filters.categoryIds } }] }, select: { id: true, name: true, parentId: true } })
        : Promise.resolve([]),
      filters.productIds?.length
        ? this.prisma.product.findMany({ where: { organizationId, id: { in: filters.productIds } }, select: { id: true, name: true, sku: true } })
        : Promise.resolve([]),
      filters.supplierIds?.length
        ? this.prisma.supplier.findMany({ where: { organizationId, id: { in: filters.supplierIds } }, select: { id: true, name: true } })
        : Promise.resolve([]),
    ]);
    const chosen = categories.filter((c) => filters.categoryIds?.includes(c.id));
    if (filters.categoryIds && chosen.length !== filters.categoryIds.length) throw new InvalidDataError('Categoria inválida', 'INVALID_REPORT_FILTERS');
    if (filters.productIds && products.length !== filters.productIds.length) throw new InvalidDataError('Produto inválido', 'INVALID_REPORT_FILTERS');
    if (filters.supplierIds && suppliers.length !== filters.supplierIds.length) throw new InvalidDataError('Fornecedor inválido', 'INVALID_REPORT_FILTERS');
    return {
      expandedCategoryIds: filters.categoryIds ? categories.map((c) => c.id) : undefined,
      categoryNames: chosen.map((c) => c.name),
      productNames: products.map((p) => `${p.name} (${p.sku})`),
      supplierNames: suppliers.map((s) => s.name),
    };
  }

  /**
   * Executa um relatório com a visibilidade do utilizador (pedido HTTP ou dono de um
   * agendamento). Não regista auditoria — ver run/export/agendamentos.
   */
  async execute(actor: AuthContext, key: string, input: unknown, mode: 'screen' | 'export'): Promise<ReportExecution> {
    const def = this.definitionFor(actor, key);
    const today = todayIn(this.timeZone);
    const filters = normalizeFilters(def, sanitizeFilterInput(input), today);
    const scope = await this.resolveScope(actor, filters, def);
    const refs = await this.resolveReferences(scope.organizationId, filters);
    const runFilters: ReportFilters = { ...filters, categoryIds: refs.expandedCategoryIds };
    const rowLimit = mode === 'screen' ? SCREEN_ROW_LIMIT : EXPORT_ROW_LIMIT;

    let result: ReportResult;
    if (!scope.stockPointIds.length) {
      result = { columns: [], rows: [], notes: ['Sem pontos de stock visíveis para os filtros indicados.'] };
    } else {
      result = await def.run({ prisma: this.prisma, scope, filters: runFilters, limit: rowLimit + 1 });
    }
    const truncated = result.rows.length > rowLimit;
    const rows = truncated ? result.rows.slice(0, rowLimit) : result.rows;
    const notes = [...(result.notes ?? [])];
    if (truncated) {
      notes.unshift(
        mode === 'screen'
          ? `Resultado limitado a ${SCREEN_ROW_LIMIT.toLocaleString('pt-PT')} linhas no ecrã. Restrinja os filtros ou exporte (até ${EXPORT_ROW_LIMIT.toLocaleString('pt-PT')} linhas).`
          : `Resultado limitado a ${EXPORT_ROW_LIMIT.toLocaleString('pt-PT')} linhas. Restrinja os filtros para obter o resultado completo.`,
      );
    }
    const totals = result.totals ?? computeTotals(result.columns, rows);
    if (truncated && !result.totals && totals) notes.push('Totais calculados sobre as linhas apresentadas.');

    const meta = await this.buildMeta(actor, def, filters, scope, refs);
    return { definition: def, filters, scope, result: { ...result, rows, totals, notes }, truncated, rowLimit, meta };
  }

  private async buildMeta(
    actor: AuthContext,
    def: ReportDefinition,
    filters: ReportFilters,
    scope: ReportScope,
    refs: { categoryNames: string[]; productNames: string[]; supplierNames: string[] },
  ): Promise<ReportExecution['meta']> {
    const [org, units, points] = await Promise.all([
      this.prisma.organization.findUniqueOrThrow({ where: { id: scope.organizationId }, select: { name: true } }),
      this.prisma.businessUnit.findMany({ where: { id: { in: scope.businessUnitIds } }, select: { name: true }, orderBy: { name: 'asc' } }),
      filters.stockPointIds?.length
        ? this.prisma.stockPoint.findMany({ where: { id: { in: scope.stockPointIds } }, select: { name: true }, orderBy: { name: 'asc' } })
        : Promise.resolve([]),
    ]);
    const list = (names: string[], max = 6) => (names.length > max ? `${names.slice(0, max).join(', ')} e mais ${names.length - max}` : names.join(', '));
    const allUnits = !filters.businessUnitIds?.length && AccessPolicy.seesAllBusinessUnits(actor);
    const businessUnits = allUnits ? `Todas as UN (${units.length})` : list(units.map((u) => u.name)) || '—';
    const lines: ReportMetaLine[] = [
      { label: 'Organização', value: org.name },
      { label: 'Unidade de Negócio', value: businessUnits },
      {
        label: 'Pontos de stock',
        value: points.length ? list(points.map((p) => p.name)) : `Todos os pontos visíveis (${scope.stockPointIds.length})`,
      },
    ];
    if (filters.from && filters.to) {
      lines.push({
        label: 'Período',
        value: `${formatDayPt(filters.from)} a ${formatDayPt(filters.to)}${filters.periodDays ? ` (últimos ${filters.periodDays} dias)` : ''}`,
      });
    }
    if (def.filters.date) lines.push({ label: 'Data', value: formatDayPt(filters.date ?? scope.today ?? todayIn(this.timeZone)) });
    if (refs.categoryNames.length) lines.push({ label: 'Categorias', value: list(refs.categoryNames) });
    if (refs.productNames.length) lines.push({ label: 'Produtos', value: list(refs.productNames) });
    if (refs.supplierNames.length) lines.push({ label: 'Fornecedores', value: list(refs.supplierNames) });
    if (filters.groupBy) lines.push({ label: 'Agrupamento', value: REPORT_GROUP_BY_LABELS[filters.groupBy] });
    for (const p of def.filters.params ?? []) {
      const value = filters.params?.[p.key];
      if (value === undefined) continue;
      const text =
        p.type === 'boolean' ? (value ? 'Sim' : 'Não') : p.type === 'select' ? (p.options?.find((o) => o.value === value)?.label ?? String(value)) : String(value);
      lines.push({ label: p.label, value: text });
    }
    const now = new Date();
    return {
      generatedAt: now.toISOString(),
      generatedBy: actor.name,
      organizationName: org.name,
      businessUnits,
      lines: [...lines, { label: 'Gerado em', value: `${formatDateTimePt(now, this.timeZone)} (${this.timeZone})` }, { label: 'Gerado por', value: `${actor.name} (${actor.email})` }],
      currency: scope.currency,
      timeZone: this.timeZone,
    };
  }

  /** POST /reports/:key/run — resultado no ecrã (auditado). */
  async run(actor: AuthContext, key: string, input: unknown): Promise<ReportRunResponse> {
    const execution = await this.execute(actor, key, input, 'screen');
    await this.audit.record({
      organizationId: execution.scope.organizationId,
      userId: actor.userId,
      action: 'REPORT_GENERATED',
      entityType: 'Report',
      entityId: key,
      details: { filters: execution.filters, rows: execution.result.rows.length, truncated: execution.truncated },
    });
    const favorite = await this.prisma.reportFavorite.findUnique({ where: { userId_reportKey: { userId: actor.userId, reportKey: key } } });
    return {
      report: this.entry(execution.definition, !!favorite),
      filters: execution.filters,
      result: execution.result,
      truncated: execution.truncated,
      rowCount: execution.result.rows.length,
      rowLimit: execution.rowLimit,
      meta: execution.meta,
    };
  }

  /** Ficheiro PDF/Excel/CSV com cabeçalho (UN, filtros, data/hora e utilizador). */
  async toFile(execution: ReportExecution, format: ExportFormat): Promise<ReportFile> {
    const table: ExportTable = {
      title: execution.definition.title,
      subtitle: execution.definition.description,
      meta: execution.meta.lines,
      columns: execution.result.columns.map((c) => ({ key: c.key, label: c.label, type: c.type, decimals: c.decimals, width: c.width })),
      rows: execution.result.rows,
      totals: execution.result.totals && Object.keys(execution.result.totals).length ? execution.result.totals : undefined,
      currency: execution.scope.currency,
      notes: execution.result.notes,
      timeZone: execution.meta.timeZone,
    };
    const data = await exportTable(table, format);
    return { data, fileName: exportFileName(execution.definition.title, format), contentType: exportMimeType(format), rows: table.rows.length };
  }

  /** POST /reports/:key/export?format= — exportação (auditada). */
  async export(actor: AuthContext, key: string, input: unknown, format: ExportFormat): Promise<ReportFile> {
    const execution = await this.execute(actor, key, input, 'export');
    const file = await this.toFile(execution, format);
    await this.audit.record({
      organizationId: execution.scope.organizationId,
      userId: actor.userId,
      action: 'REPORT_EXPORTED',
      entityType: 'Report',
      entityId: key,
      details: { filters: execution.filters, format, rows: file.rows, truncated: execution.truncated },
    });
    return file;
  }

  // ─── Vistas (UC-S12 A2) ────────────────────────────────────────────────────

  async listViews(actor: AuthContext, reportKey?: string) {
    const organizationId = AccessPolicy.organizationOf(actor);
    const keys = REPORT_DEFINITIONS.filter((d) => this.canAccess(actor, d)).map((d) => d.key);
    const views = await this.prisma.reportView.findMany({
      where: {
        organizationId,
        reportKey: reportKey ? { equals: reportKey, in: keys } : { in: keys },
        OR: [{ userId: actor.userId }, { shared: true }],
      },
      include: { user: { select: { name: true } } },
      orderBy: [{ reportKey: 'asc' }, { name: 'asc' }],
    });
    const titles = new Map(REPORT_DEFINITIONS.map((d) => [d.key, d.title]));
    return views.map((v) => ({
      id: v.id,
      reportKey: v.reportKey,
      reportTitle: titles.get(v.reportKey) ?? v.reportKey,
      name: v.name,
      filters: v.filters,
      shared: v.shared,
      own: v.userId === actor.userId,
      ownerName: v.user.name,
      updatedAt: v.updatedAt,
    }));
  }

  /** Valida filtros a guardar (vista/agendamento) e devolve-os limpos (sem normalizar o período). */
  async validateStoredFilters(actor: AuthContext, key: string, input: unknown): Promise<Record<string, unknown>> {
    const def = this.definitionFor(actor, key);
    const clean = sanitizeFilterInput(input);
    const filters = normalizeFilters(def, clean, todayIn(this.timeZone));
    if (filters.businessUnitIds || filters.stockPointIds) await this.resolveScope(actor, filters, { ...def, filters: { ...def.filters, singleStockPoint: false } });
    await this.resolveReferences(AccessPolicy.organizationOf(actor), filters);
    return clean;
  }

  async createView(actor: AuthContext, dto: { reportKey: string; name: string; filters: unknown; shared?: boolean }) {
    const organizationId = AccessPolicy.organizationOf(actor);
    const filters = await this.validateStoredFilters(actor, dto.reportKey, dto.filters);
    const view = await this.prisma.reportView.create({
      data: { organizationId, userId: actor.userId, reportKey: dto.reportKey, name: dto.name.trim(), filters: filters as Prisma.InputJsonValue, shared: !!dto.shared },
    });
    return { id: view.id };
  }

  private async ownView(actor: AuthContext, id: string, allowSuperAdmin: boolean) {
    const organizationId = AccessPolicy.organizationOf(actor);
    const view = await this.prisma.reportView.findFirst({ where: { id, organizationId } });
    if (!view || (view.userId !== actor.userId && !view.shared)) throw new EntityNotFoundError('Vista', id);
    if (view.userId !== actor.userId && !(allowSuperAdmin && AccessPolicy.isSuperAdmin(actor))) {
      throw new AccessDeniedError('Só o autor pode alterar esta vista');
    }
    return view;
  }

  async updateView(actor: AuthContext, id: string, dto: { reportKey: string; name: string; filters: unknown; shared?: boolean }) {
    const view = await this.ownView(actor, id, false);
    if (view.reportKey !== dto.reportKey) throw new InvalidDataError('A vista pertence a outro relatório');
    const filters = await this.validateStoredFilters(actor, dto.reportKey, dto.filters);
    await this.prisma.reportView.update({
      where: { id },
      data: { name: dto.name.trim(), filters: filters as Prisma.InputJsonValue, shared: !!dto.shared },
    });
    return { id };
  }

  async deleteView(actor: AuthContext, id: string): Promise<void> {
    await this.ownView(actor, id, true);
    await this.prisma.reportView.delete({ where: { id } });
  }
}
