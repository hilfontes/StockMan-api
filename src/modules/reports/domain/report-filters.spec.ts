import { AccessDeniedError, InvalidDataError } from '@/shared/domain/errors/domain.error';
import type { ReportFilterSpec } from './report-definition';
import { computeTotals, normalizeFilters, toRelativeFilters } from './report-filters';
import { intersectScope } from './report-scope';

const TODAY = '2026-12-10';
const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const P1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const P2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const P3 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const spec = (filters: ReportFilterSpec) => ({ filters });

describe('normalizeFilters', () => {
  it('aplica o período por omissão relativo a hoje', () => {
    const f = normalizeFilters(spec({ period: 'required', defaultPeriodDays: 30 }), {}, TODAY);
    expect(f).toMatchObject({ from: '2026-11-11', to: TODAY });
  });

  it('período opcional sem datas fica sem período', () => {
    expect(normalizeFilters(spec({ period: 'optional' }), {}, TODAY).from).toBeUndefined();
  });

  it('período opcional com defaultPeriodDays aplica o período por omissão', () => {
    expect(normalizeFilters(spec({ period: 'optional', defaultPeriodDays: 7 }), {}, TODAY)).toMatchObject({ from: '2026-12-04', to: TODAY });
  });

  it('converte "últimos N dias" e completa a data em falta', () => {
    expect(normalizeFilters(spec({ period: 'required' }), { periodDays: 7 }, TODAY)).toMatchObject({ from: '2026-12-04', to: TODAY, periodDays: 7 });
    expect(normalizeFilters(spec({ period: 'required' }), { from: '2026-12-01' }, TODAY)).toMatchObject({ from: '2026-12-01', to: TODAY });
  });

  it('rejeita datas inválidas, invertidas, futuras ou período excessivo', () => {
    expect(() => normalizeFilters(spec({ period: 'required' }), { from: '2026-13-01', to: TODAY }, TODAY)).toThrow(InvalidDataError);
    expect(() => normalizeFilters(spec({ period: 'required' }), { from: '2026-12-10', to: '2026-12-01' }, TODAY)).toThrow(/anterior/);
    expect(() => normalizeFilters(spec({ date: 'required' }), { date: '2026-12-11' }, TODAY)).toThrow(/futura/);
    expect(() => normalizeFilters(spec({ period: 'required' }), { from: '2020-01-01', to: TODAY }, TODAY)).toThrow(/exceder/);
  });

  it('data obrigatória por omissão = hoje', () => {
    expect(normalizeFilters(spec({ date: 'required' }), {}, TODAY).date).toBe(TODAY);
  });

  it('descarta filtros não aplicáveis ao relatório', () => {
    const f = normalizeFilters(spec({}), { from: '2026-12-01', categoryIds: [U1], productIds: [P1], groupBy: 'MONTH' }, TODAY);
    expect(f.from).toBeUndefined();
    expect(f.categoryIds).toBeUndefined();
    expect(f.productIds).toBeUndefined();
    expect(f.groupBy).toBeUndefined();
  });

  it('valida identificadores e produto único', () => {
    expect(() => normalizeFilters(spec({ products: true }), { productIds: ['x'] }, TODAY)).toThrow(/identificador/);
    expect(() => normalizeFilters(spec({ singleProduct: true }), {}, TODAY)).toThrow(/produto/);
    expect(() => normalizeFilters(spec({ singleProduct: true }), { productIds: [P1, P2] }, TODAY)).toThrow(/produto/);
    expect(normalizeFilters(spec({ singleProduct: true }), { productIds: [P1, P1] }, TODAY).productIds).toEqual([P1]);
  });

  it('agrupamento: omissão e opções válidas', () => {
    const s = spec({ groupBy: { options: ['STOCK_POINT', 'MONTH'], default: 'STOCK_POINT' } });
    expect(normalizeFilters(s, {}, TODAY).groupBy).toBe('STOCK_POINT');
    expect(normalizeFilters(s, { groupBy: 'MONTH' }, TODAY).groupBy).toBe('MONTH');
    expect(() => normalizeFilters(s, { groupBy: 'SUPPLIER' }, TODAY)).toThrow(/Agrupamento/);
  });

  it('parâmetros: omissão, tipos, mínimo e máximo', () => {
    const s = spec({
      params: [
        { key: 'days', label: 'Dias', type: 'integer', default: 30, min: 1, max: 365 },
        { key: 'expired', label: 'Expirados', type: 'boolean', default: true },
        { key: 'level', label: 'Estado', type: 'select', default: 'ALL', options: [{ value: 'ALL', label: 'Todos' }, { value: 'OUT', label: 'Sem stock' }] },
      ],
    });
    expect(normalizeFilters(s, {}, TODAY).params).toEqual({ days: 30, expired: true, level: 'ALL' });
    expect(normalizeFilters(s, { params: { days: '60', expired: 'false', level: 'OUT' } }, TODAY).params).toEqual({ days: 60, expired: false, level: 'OUT' });
    expect(() => normalizeFilters(s, { params: { days: 0 } }, TODAY)).toThrow(/mínimo 1/);
    expect(() => normalizeFilters(s, { params: { days: 400 } }, TODAY)).toThrow(/máximo 365/);
    expect(() => normalizeFilters(s, { params: { days: 1.5 } }, TODAY)).toThrow(/inteiro/);
    expect(() => normalizeFilters(s, { params: { level: 'X' } }, TODAY)).toThrow(/opção/);
  });

  it('agendamentos guardam período relativo', () => {
    expect(toRelativeFilters({ from: '2026-12-01', to: '2026-12-07', date: '2026-12-07', groupBy: 'MONTH' })).toEqual({ periodDays: 7, groupBy: 'MONTH' });
  });
});

describe('intersectScope', () => {
  const visible = [
    { id: P1, businessUnitId: U1 },
    { id: P2, businessUnitId: U1 },
    { id: P3, businessUnitId: U2 },
  ];
  const superAdmin = { seesAllBusinessUnits: true, businessUnitId: null };
  const manager = { seesAllBusinessUnits: false, businessUnitId: U1 };

  it('sem filtros devolve todos os pontos visíveis e as suas UN', () => {
    expect(intersectScope(visible, {}, superAdmin)).toEqual({ stockPointIds: [P1, P2, P3], businessUnitIds: [U1, U2] });
  });

  it('filtra por várias UN (Todas as UN só para quem as vê)', () => {
    expect(intersectScope(visible, { businessUnitIds: [U2] }, superAdmin).stockPointIds).toEqual([P3]);
    expect(intersectScope(visible, { businessUnitIds: [U1, U2] }, superAdmin).stockPointIds).toHaveLength(3);
    expect(() => intersectScope(visible, { businessUnitIds: [U2] }, manager)).toThrow(AccessDeniedError);
    expect(() => intersectScope(visible, { businessUnitIds: [U1, U2] }, manager)).toThrow(AccessDeniedError);
  });

  it('interseta os pontos pedidos com os visíveis', () => {
    const operatorVisible = [{ id: P2, businessUnitId: U1 }];
    expect(intersectScope(operatorVisible, { stockPointIds: [P1, P2] }, manager).stockPointIds).toEqual([P2]);
    expect(() => intersectScope(operatorVisible, { stockPointIds: [P1] }, manager)).toThrow(AccessDeniedError);
    expect(() => intersectScope(visible, { businessUnitIds: [U2], stockPointIds: [P1] }, superAdmin)).toThrow(AccessDeniedError);
  });
});

describe('computeTotals', () => {
  it('soma, média e contagem por coluna (ignora vazios)', () => {
    const totals = computeTotals(
      [
        { key: 'name', label: 'Nome' },
        { key: 'qty', label: 'Qtd', total: 'sum' },
        { key: 'days', label: 'Dias', total: 'avg' },
        { key: 'lot', label: 'Lote', total: 'count' },
      ],
      [
        { name: 'A', qty: 1.5, days: 10, lot: 'L1' },
        { name: 'B', qty: '2.25', days: null, lot: '' },
        { name: 'C', qty: 3, days: 20, lot: 'L3' },
      ],
    );
    expect(totals).toEqual({ qty: 6.75, days: 15, lot: 2 });
  });

  it('sem colunas com total → undefined', () => {
    expect(computeTotals([{ key: 'a', label: 'A' }], [{ a: 1 }])).toBeUndefined();
  });
});
