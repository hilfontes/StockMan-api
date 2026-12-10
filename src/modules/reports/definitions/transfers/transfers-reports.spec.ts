import { Prisma } from '@prisma/client';
import { INVENTORY_REPORTS } from '../inventory';
import { MANAGEMENT_REPORTS } from '../management';
import { RECEIPTS_REPORTS } from '../receipts';
import { TRANSFERS_REPORTS } from '.';
import type { ReportRunContext } from '../../domain/report-definition';
import { divergenciasDeRemessa, summarizeDiscrepancies } from './divergencias-de-remessa';
import { LeadTimeAccumulator, stageDurations } from './lead-time';
import { daysInTransit, isTransitOverdue } from './remessas-em-transito';
import {
  addDays,
  hoursBetween,
  localDate,
  monthLabel,
  monthsBetween,
  param,
  pct,
  periodBounds,
  zonedStartOfDayUtc,
} from './report-helpers';
import { pivotByStatus } from './transfer-status-pivot';

const H = 3_600_000;

describe('report-helpers', () => {
  it('converte o início do dia local (Africa/Luanda, UTC+1) para UTC', () => {
    expect(zonedStartOfDayUtc('2026-12-01', 'Africa/Luanda').toISOString()).toBe('2026-11-30T23:00:00.000Z');
    expect(zonedStartOfDayUtc('2026-12-01', 'UTC').toISOString()).toBe('2026-12-01T00:00:00.000Z');
    // Lisboa no verão (UTC+1) e no inverno (UTC+0)
    expect(zonedStartOfDayUtc('2026-07-15', 'Europe/Lisbon').toISOString()).toBe('2026-07-14T23:00:00.000Z');
    expect(zonedStartOfDayUtc('2026-01-15', 'Europe/Lisbon').toISOString()).toBe('2026-01-15T00:00:00.000Z');
  });

  it('período inclusivo → [início, fim[ em UTC', () => {
    const b = periodBounds({ from: '2026-12-01', to: '2026-12-31' }, 'Africa/Luanda');
    expect(b.start?.toISOString()).toBe('2026-11-30T23:00:00.000Z');
    expect(b.end?.toISOString()).toBe('2026-12-31T23:00:00.000Z');
    expect(periodBounds({}, 'Africa/Luanda')).toEqual({ start: null, end: null });
  });

  it('aritmética de datas e meses', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(localDate(new Date('2026-12-10T23:30:00Z'), 'Africa/Luanda')).toBe('2026-12-11');
    expect(monthsBetween('2026-11-15', '2027-02-01')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
    expect(monthLabel('2026-12')).toBe('dez/2026');
  });

  it('percentagens, durações e parâmetros', () => {
    expect(pct(1, 3)).toBe(33.3);
    expect(pct(1, 0)).toBeNull();
    const t = new Date('2026-12-01T10:00:00Z');
    expect(hoursBetween(t, new Date(t.getTime() + 90 * 60_000))).toBe(1.5);
    expect(hoursBetween(t, null)).toBeNull();
    expect(hoursBetween(t, new Date(t.getTime() - 2))).toBe(0);
    expect(param({ params: { unit: 'DAYS' } }, 'unit', 'HOURS')).toBe('DAYS');
    expect(param({ params: { unit: 3 } }, 'unit', 'HOURS')).toBe('HOURS');
    expect(param({}, 'onlyOverdue', false)).toBe(false);
  });
});

describe('Remessas por Estado — tabela cruzada', () => {
  it('pivota grupo × estado pela ordem do ciclo de vida', () => {
    const { statuses, rows } = pivotByStatus([
      { key: 'a', label: 'Viana', status: 'CLOSED', count: 2, lines: 3, quantity: 10, value: 100 },
      { key: 'a', label: 'Viana', status: 'DRAFT', count: 1, lines: 1, quantity: 1, value: 5.555 },
      { key: 'b', label: 'Talatona', status: 'SHIPPED', count: 4, lines: 4, quantity: 4, value: 40 },
    ]);
    expect(statuses).toEqual(['DRAFT', 'SHIPPED', 'CLOSED']);
    expect(rows).toEqual([
      { key: 'a', label: 'Viana', count: 3, value: 105.56, status_DRAFT: 1, status_SHIPPED: 0, status_CLOSED: 2 },
      { key: 'b', label: 'Talatona', count: 4, value: 40, status_DRAFT: 0, status_SHIPPED: 4, status_CLOSED: 0 },
    ]);
  });
});

describe('Tempo de Tramitação', () => {
  const base = new Date('2026-12-01T08:00:00Z');
  const at = (h: number) => new Date(base.getTime() + h * H);

  it('mede as etapas; a aprovação conclui na aceitação do destino', () => {
    expect(
      stageDurations({ createdAt: base, submittedAt: at(1), approvedAt: at(3), destinationApprovedAt: at(5), shippedAt: at(8), receivedAt: at(32) }),
    ).toEqual({ creationToSubmission: 1, submissionToApproval: 4, approvalToShipping: 3, shippingToReceipt: 24, total: 32 });
  });

  it('etapas por ocorrer ficam de fora da média', () => {
    const acc = new LeadTimeAccumulator();
    acc.add({ createdAt: base, submittedAt: at(2), approvedAt: at(4), destinationApprovedAt: null, shippedAt: at(6), receivedAt: at(30) });
    acc.add({ createdAt: base, submittedAt: at(4), approvedAt: at(4), destinationApprovedAt: null, shippedAt: null, receivedAt: null });
    // retorno: criado já expedido
    acc.add({ createdAt: base, submittedAt: null, approvedAt: null, destinationApprovedAt: null, shippedAt: base, receivedAt: at(48) });
    expect(acc.transfers).toBe(3);
    expect(acc.averages('HOURS')).toEqual({
      creationToSubmission: 3,
      submissionToApproval: 1,
      approvalToShipping: 2,
      shippingToReceipt: 36,
      total: 39,
    });
    expect(acc.averages('DAYS').total).toBe(1.63);
    expect(new LeadTimeAccumulator().averages().total).toBeNull();
  });
});

describe('Remessas em Trânsito', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  it('em atraso pela data prevista ou pelo limite de dias da UN', () => {
    const shippedAt = new Date('2026-12-08T12:00:00Z');
    expect(isTransitOverdue({ shippedAt, expectedArrival: null, alertDays: 3, now, today: '2026-12-10' })).toBe(false);
    expect(isTransitOverdue({ shippedAt, expectedArrival: null, alertDays: 1, now, today: '2026-12-10' })).toBe(true);
    expect(isTransitOverdue({ shippedAt, expectedArrival: '2026-12-09', alertDays: 3, now, today: '2026-12-10' })).toBe(true);
    expect(isTransitOverdue({ shippedAt, expectedArrival: '2026-12-10', alertDays: 3, now, today: '2026-12-10' })).toBe(false);
    expect(daysInTransit(shippedAt, now)).toBe(2);
  });
});

describe('Divergências de Remessa', () => {
  it('soma faltas/sobras/danos e conta as por tratar', () => {
    const s = summarizeDiscrepancies([
      { transferId: 't1', type: 'SHORTAGE', status: 'OPEN', quantity: 2, value: 200 },
      { transferId: 't1', type: 'DAMAGE', status: 'RESOLVED', quantity: 1, value: 50 },
      { transferId: 't2', type: 'SURPLUS', status: 'DISPUTED', quantity: 3, value: 30 },
    ]);
    expect(s).toMatchObject({
      discrepancies: 3,
      transfers: 2,
      shortageQty: 2,
      shortageValue: 200,
      surplusQty: 3,
      damageValue: 50,
      pending: 2,
      pendingValue: 230,
      resolved: 1,
    });
  });
});

describe('Definições (Remessas, Receções, Inventário, Gestão)', () => {
  const defs = [...TRANSFERS_REPORTS, ...RECEIPTS_REPORTS, ...INVENTORY_REPORTS, ...MANAGEMENT_REPORTS];

  it('catálogo com os títulos do UC-S12 e chaves únicas', () => {
    expect(defs.map((d) => d.title)).toEqual([
      'Remessas por Estado',
      'Remessas entre Pontos (Matriz Origem × Destino)',
      'Tempo de Tramitação',
      'Divergências de Remessa',
      'Remessas em Trânsito',
      'Receções de Fornecedor',
      'Diferenças de Inventário',
      'Exatidão de Inventário',
      'Indicadores por UN',
    ]);
    expect(new Set(defs.map((d) => d.key)).size).toBe(defs.length);
    for (const d of defs) {
      expect(d.key).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(d.description.length).toBeGreaterThan(80);
      if (d.filters.groupBy) expect(d.filters.groupBy.options).toContain(d.filters.groupBy.default);
    }
    expect(MANAGEMENT_REPORTS[0].roles).toEqual(['SUPER_ADMIN', 'BU_ADMIN', 'VIEWER']);
  });

  /** Base de dados falsa: guarda as consultas e devolve linhas vazias. */
  function fakeContext(filters: ReportRunContext['filters'] = {}) {
    const queries: Prisma.Sql[] = [];
    const prisma = {
      $queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) => {
        queries.push(Prisma.sql(strings, ...values));
        return Promise.resolve([]);
      },
    };
    const ctx = {
      prisma: prisma as unknown as ReportRunContext['prisma'],
      scope: {
        organizationId: 'org-1',
        stockPointIds: ['sp-1', 'sp-2'],
        businessUnitIds: ['bu-1'],
        currency: 'AOA',
        timeZone: 'Africa/Luanda',
        userId: 'u-1',
        role: 'SUPER_ADMIN' as const,
      },
      filters: { from: '2026-11-01', to: '2026-11-30', ...filters },
      limit: 500,
    };
    return { ctx, queries };
  }

  it.each(defs.map((d) => [d.key, d] as const))('%s filtra pela Organização e pelos pontos do âmbito (consultas parametrizadas)', async (_key, def) => {
    const { ctx, queries } = fakeContext({ categoryIds: ['cat-1'], productIds: ['p-1'], supplierIds: ['s-1'] });
    const result = await def.run(ctx);
    expect(Array.isArray(result.rows)).toBe(true);
    expect(result.columns.length).toBeGreaterThan(0);
    expect(queries.length).toBeGreaterThan(0);
    for (const q of queries) {
      expect(q.values).toContain('org-1');
      expect(q.values).toContainEqual(['sp-1', 'sp-2']);
      // nenhum valor do utilizador é concatenado no texto SQL
      expect(q.sql).not.toContain('org-1');
      expect(q.sql).not.toContain('sp-1');
      expect(q.sql).not.toContain('cat-1');
    }
  });

  it('divergências: todas as apresentações devolvem colunas', async () => {
    for (const view of ['TRANSFER', 'POINT', 'DETAIL']) {
      const { ctx } = fakeContext({ params: { view } });
      const r = await divergenciasDeRemessa.run(ctx);
      expect(r.columns.length).toBeGreaterThan(5);
    }
  });
});
