import type { PrismaClient } from '@prisma/client';
import type { Permission, Role } from '@/shared/domain/auth-context';
import type { ExportColumnType } from '@/shared/infrastructure/export/table-export';

/**
 * Contrato dos relatórios (UC-S12). Cada relatório é uma definição pura registada em
 * definitions/<tema>/index.ts; o ReportsService trata da visibilidade, dos filtros comuns,
 * da auditoria, das exportações (PDF/Excel/CSV), das vistas, favoritos e agendamentos.
 */
export type ReportTheme = 'STOCK' | 'MOVEMENTS' | 'TRANSFERS' | 'RECEIPTS' | 'INVENTORY' | 'MANAGEMENT';

export const REPORT_THEME_LABELS: Record<ReportTheme, string> = {
  STOCK: 'Stock',
  MOVEMENTS: 'Movimentos',
  TRANSFERS: 'Remessas',
  RECEIPTS: 'Receções',
  INVENTORY: 'Inventário',
  MANAGEMENT: 'Gestão',
};

export type ReportGroupBy = 'STOCK_POINT' | 'BUSINESS_UNIT' | 'CATEGORY' | 'PRODUCT' | 'MONTH' | 'SUPPLIER' | 'REASON' | 'STATUS';

export const REPORT_GROUP_BY_LABELS: Record<ReportGroupBy, string> = {
  STOCK_POINT: 'Por ponto de stock',
  BUSINESS_UNIT: 'Por Unidade de Negócio',
  CATEGORY: 'Por categoria',
  PRODUCT: 'Por produto',
  MONTH: 'Por mês',
  SUPPLIER: 'Por fornecedor',
  REASON: 'Por motivo',
  STATUS: 'Por estado',
};

/** Parâmetro específico de um relatório (ex.: "dias sem saídas", "dias até à validade") */
export interface ReportParam {
  key: string;
  label: string;
  type: 'integer' | 'number' | 'boolean' | 'select';
  default: number | boolean | string;
  min?: number;
  max?: number;
  options?: Array<{ value: string; label: string }>;
  help?: string;
}

export interface ReportFilterSpec {
  /** Período (de/até): obrigatório, opcional ou não aplicável (omitido) */
  period?: 'required' | 'optional';
  /** Dias do período por omissão quando não indicado (ex.: 30) */
  defaultPeriodDays?: number;
  /** Data única (ex.: "Stock a uma Data") */
  date?: 'required' | 'optional';
  categories?: boolean;
  products?: boolean;
  /** Produto único obrigatório (ex.: Kardex) */
  singleProduct?: boolean;
  /** Exige exatamente um ponto de stock (ex.: Kardex) */
  singleStockPoint?: boolean;
  /** Fornecedores (receções) */
  suppliers?: boolean;
  groupBy?: { options: ReportGroupBy[]; default: ReportGroupBy };
  params?: ReportParam[];
}

/** Filtros pedidos pelo utilizador, já validados pelo serviço */
export interface ReportFilters {
  businessUnitIds?: string[];
  stockPointIds?: string[];
  /** AAAA-MM-DD (inclusivo) */
  from?: string;
  /** AAAA-MM-DD (inclusivo) */
  to?: string;
  /** AAAA-MM-DD */
  date?: string;
  /**
   * Período relativo: últimos N dias até hoje (inclusive). Usado pelos agendamentos e vistas;
   * o serviço converte-o em from/to antes de chamar a definição.
   */
  periodDays?: number;
  /** Já inclui as subcategorias das categorias escolhidas (expandido pelo serviço) */
  categoryIds?: string[];
  productIds?: string[];
  supplierIds?: string[];
  groupBy?: ReportGroupBy;
  params?: Record<string, number | boolean | string>;
}

/** Visibilidade resolvida pelo serviço — as definições filtram SEMPRE por estes valores */
export interface ReportScope {
  organizationId: string;
  /** Pontos visíveis ao utilizador já intersetados com os filtros UN/ponto (nunca vazio: sem pontos → relatório vazio) */
  stockPointIds: string[];
  /** UN desses pontos */
  businessUnitIds: string[];
  currency: string;
  timeZone: string;
  /** Data de hoje no fuso da aplicação (AAAA-MM-DD); preenchida sempre pelo serviço */
  today?: string;
  userId: string;
  role: Role;
}

export interface ReportColumn {
  key: string;
  label: string;
  type?: ExportColumnType;
  decimals?: number;
  /** Total na linha de totais */
  total?: 'sum' | 'avg' | 'count';
  /** Largura relativa no PDF */
  width?: number;
  /** Ligação no ecrã: modelo com {campo}, ex.: "/remessas/{transferId}" */
  link?: string;
}

export interface ReportChart {
  type: 'bar' | 'stacked-bar' | 'line' | 'pie';
  /** Coluna das categorias/eixo X (linhas com o mesmo valor de x são somadas no gráfico) */
  x: string;
  /** Colunas numéricas apresentadas */
  series: Array<{ key: string; label: string }>;
  /** Máximo de categorias a apresentar (as restantes são ignoradas no gráfico) */
  limit?: number;
}

/** Matriz (ex.: Origem × Destino) — apresentada no ecrã como tabela cruzada */
export interface ReportMatrix {
  rowKey: string;
  rowLabel: string;
  /** Opcional: coluna com o id da linha (agrupa por id e mostra rowKey; evita juntar nomes iguais) */
  rowIdKey?: string;
  columnKey: string;
  /** Opcional: coluna com o id da coluna da matriz (agrupa por id e mostra columnKey) */
  columnIdKey?: string;
  valueKey: string;
  valueType?: ExportColumnType;
}

/** Destaque de linhas no ecrã: a linha fica com o tom indicado quando row[key] === when */
export interface ReportRowTone {
  key: string;
  when: unknown;
  tone: 'warning' | 'danger' | 'success';
}

export interface ReportResult {
  columns: ReportColumn[];
  rows: Array<Record<string, unknown>>;
  /** Calculados pelo serviço a partir de columns[].total quando omitidos */
  totals?: Record<string, unknown>;
  chart?: ReportChart;
  matrix?: ReportMatrix;
  /** Indicadores em cartões acima da tabela */
  kpis?: Array<{ label: string; value: number | string; type?: ExportColumnType }>;
  notes?: string[];
  /** Destaque opcional de linhas (ex.: "Em atraso" = "Sim" → danger); o primeiro que corresponder vence */
  rowTone?: ReportRowTone | ReportRowTone[];
}

export interface ReportRunContext {
  prisma: PrismaClient;
  scope: ReportScope;
  filters: ReportFilters;
  /** Limite de linhas (o serviço marca o resultado como truncado se for atingido) */
  limit: number;
}

export interface ReportDefinition {
  /** Identificador estável (kebab-case), usado em URLs, vistas, favoritos e agendamentos */
  key: string;
  theme: ReportTheme;
  title: string;
  description: string;
  filters: ReportFilterSpec;
  /** Perfis com acesso (por omissão todos os perfis de Organização; o Operador vê só os seus pontos) */
  roles?: Role[];
  /** Permissão adicional exigida (o Super Admin tem sempre acesso), ex.: SELL nos relatórios de vendas */
  permission?: Permission;
  run(ctx: ReportRunContext): Promise<ReportResult>;
}
