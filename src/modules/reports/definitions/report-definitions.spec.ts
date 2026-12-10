import { Prisma, type PrismaClient } from '@prisma/client';
import type { ReportRunContext, ReportScope } from '../domain/report-definition';
import { endOfDay } from '../domain/report-time';
import { REPORT_DEFINITIONS } from './index';
import { kardexSummary } from './movements/movements-kardex';
import { turnoverMetrics } from './movements/movements-turnover';
import { stockAtDateReport, type StockAtDateRow } from './stock/stock-at-date';
import { excessReasons } from './stock/stock-excess';
import { daysSince } from './stock/stock-shortage';

const TZ = 'Africa/Luanda';
const TODAY = '2026-12-10';
const scope: ReportScope = {
  organizationId: '00000000-0000-4000-8000-000000000001',
  stockPointIds: ['00000000-0000-4000-8000-0000000000a1'],
  businessUnitIds: ['00000000-0000-4000-8000-0000000000b1'],
  currency: 'AOA',
  timeZone: TZ,
  today: TODAY,
  userId: '00000000-0000-4000-8000-0000000000c1',
  role: 'SUPER_ADMIN',
};

/** Prisma simulado: devolve as linhas indicadas e guarda os parâmetros SQL de cada consulta. */
function fakePrisma(rows: unknown[]) {
  const calls: unknown[][] = [];
  const prisma = {
    $queryRaw: jest.fn((strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push(Prisma.sql(strings, ...values).values);
      return Promise.resolve(rows);
    }),
  } as unknown as PrismaClient;
  return { prisma, calls };
}

function row(partial: Partial<StockAtDateRow>): StockAtDateRow {
  return {
    business_unit_name: 'Luanda',
    stock_point_id: scope.stockPointIds[0],
    stock_point_name: 'Armazém Central',
    product_id: '00000000-0000-4000-8000-0000000000d1',
    sku: 'SKU-1',
    product_name: 'Arroz 1kg',
    category_name: 'Mercearia',
    unit_code: 'UN',
    quantity: 10,
    unit_cost: 500,
    last_movement: new Date('2026-12-09T10:00:00Z'),
    current_quantity: 10,
    current_cost: 500,
    ...partial,
  };
}

describe('catálogo de relatórios', () => {
  it('chaves únicas em kebab-case e definições completas', () => {
    const keys = REPORT_DEFINITIONS.map((d) => d.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const d of REPORT_DEFINITIONS) {
      expect(d.key).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(d.title.length).toBeGreaterThan(3);
      if (d.filters.groupBy) expect(d.filters.groupBy.options).toContain(d.filters.groupBy.default);
    }
    expect(keys).toEqual(
      expect.arrayContaining([
        'stock-current',
        'stock-valuation',
        'stock-at-date',
        'stock-shortage',
        'stock-excess',
        'stock-expiry',
        'movements-kardex',
        'movements-summary',
        'movements-turnover',
        'movements-adjustments',
      ]),
    );
  });
});

describe('Stock a uma Data', () => {
  const ctx = (prisma: PrismaClient, date: string): ReportRunContext => ({ prisma, scope, filters: { date, params: { onlyWithStock: true } }, limit: 100 });

  it('reconstrução para hoje coincide com o saldo atual (variação zero)', async () => {
    const { prisma, calls } = fakePrisma([row({}), row({ product_id: 'p2', sku: 'SKU-2', quantity: 3.5, current_quantity: 3.5, unit_cost: 200, current_cost: 200 })]);
    const result = await stockAtDateReport.run(ctx(prisma, TODAY));

    expect(result.rows).toHaveLength(2);
    for (const r of result.rows) expect(r.variation).toBe(0);
    expect(result.totals).toMatchObject({ quantity: 13.5, currentQuantity: 13.5, variation: 0, value: 5700 });
    expect(result.kpis?.find((k) => k.label === 'Variação de valor')?.value).toBe(0);
    // o corte é o fim do dia (00:00 local do dia seguinte), no fuso da aplicação
    const dates = calls[0].filter((v): v is Date => v instanceof Date).map((d) => d.toISOString());
    expect(dates).toContain(endOfDay(TODAY, TZ).toISOString());
    expect(dates).toContain('2026-12-10T23:00:00.000Z');
  });

  it('numa data passada valoriza ao custo da data e mostra a variação até hoje', async () => {
    const { prisma, calls } = fakePrisma([row({ quantity: 4, unit_cost: 450, current_quantity: 10, current_cost: 500 })]);
    const result = await stockAtDateReport.run(ctx(prisma, '2026-11-30'));
    expect(result.rows[0]).toMatchObject({ quantity: 4, value: 1800, currentQuantity: 10, variation: 6, currentValue: 5000 });
    const dates = calls[0].filter((v): v is Date => v instanceof Date).map((d) => d.toISOString());
    expect(dates).toContain('2026-11-30T23:00:00.000Z');
  });
});

describe('Kardex por Produto', () => {
  it('saldo final = saldo inicial + entradas − saídas (saldo após o último movimento)', () => {
    const s = kardexSummary(10, [
      { direction: 'IN', quantity: 5, balanceAfter: 15 },
      { direction: 'OUT', quantity: 3, balanceAfter: 12 },
      { direction: 'OUT', quantity: 2.5, balanceAfter: 9.5 },
    ]);
    expect(s).toEqual({ openingBalance: 10, totalIn: 5, totalOut: 5.5, closingBalance: 9.5 });
    expect(s.openingBalance + s.totalIn - s.totalOut).toBeCloseTo(s.closingBalance);
  });

  it('sem movimentos no período o saldo final é o inicial', () => {
    expect(kardexSummary(7, [])).toEqual({ openingBalance: 7, totalIn: 0, totalOut: 0, closingBalance: 7 });
  });
});

describe('Rotação de Stock', () => {
  it('rotação = saídas ÷ stock médio; cobertura = dias ÷ rotação', () => {
    const m = turnoverMetrics({ opening: 100, closing: 50, outflow: 150, days: 30 });
    expect(m.average).toBe(75);
    expect(m.turnover).toBe(2);
    expect(m.annualTurnover).toBeCloseTo(24.33, 2);
    expect(m.coverageDays).toBe(15);
  });

  it('sem stock médio ou sem saídas os indicadores ficam indefinidos', () => {
    expect(turnoverMetrics({ opening: 0, closing: 0, outflow: 5, days: 30 }).turnover).toBeNull();
    expect(turnoverMetrics({ opening: 10, closing: 10, outflow: 0, days: 30 })).toMatchObject({ turnover: 0, coverageDays: null });
  });
});

describe('Excesso, rutura', () => {
  it('classifica stock parado, cobertura e acima do máximo', () => {
    expect(excessReasons({ idleDays: 90, coverage: null, quantity: 5, maxStock: null }, 60, 45)).toEqual({ idle: true, reasons: ['Sem saídas há 90 dias'] });
    expect(excessReasons({ idleDays: 2, coverage: 80, quantity: 50, maxStock: 40 }, 60, 45)).toEqual({
      idle: false,
      reasons: ['Cobertura de 80 dias', 'Acima do máximo'],
    });
    expect(excessReasons({ idleDays: 2, coverage: 10, quantity: 5, maxStock: 40 }, 60, 45).reasons).toEqual([]);
  });

  it('dias desde o início da rutura', () => {
    const now = new Date('2026-12-10T12:00:00Z');
    expect(daysSince(new Date('2026-12-07T13:00:00Z'), now)).toBe(2);
    expect(daysSince(null, now)).toBeNull();
  });
});
