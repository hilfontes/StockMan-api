import { stockStatus, suggestedReplenishment } from './stock-status';

describe('stockStatus (UC-S06 regras de cálculo)', () => {
  const base = { minStock: 10, maxStock: 100, daysLeft: null };

  it('quantidade 0 → Sem Stock', () => expect(stockStatus({ ...base, quantity: 0 })).toBe('OUT'));
  it('0 < quantidade ≤ mínimo → Stock Baixo', () => expect(stockStatus({ ...base, quantity: 10 })).toBe('LOW'));
  it('acima do máximo → Excesso', () => expect(stockStatus({ ...base, quantity: 101 })).toBe('EXCESS'));
  it('cobertura > 45 dias → Excesso', () => expect(stockStatus({ ...base, quantity: 50, daysLeft: 46 })).toBe('EXCESS'));
  it('cobertura ≤ 3 dias → Em Observação', () => expect(stockStatus({ ...base, quantity: 50, daysLeft: 2.5 })).toBe('WATCH'));
  it('restantes casos → Em Stock', () => expect(stockStatus({ ...base, quantity: 50, daysLeft: 10 })).toBe('OK'));
  it('sem máximo nunca é excesso por quantidade', () =>
    expect(stockStatus({ quantity: 1_000_000, minStock: 10, maxStock: null, daysLeft: null })).toBe('OK'));
});

describe('suggestedReplenishment (UC-S07 A2)', () => {
  it('Máximo − (Stock + A Receber)', () =>
    expect(suggestedReplenishment({ quantity: 20, incoming: 30, minStock: 10, maxStock: 100 })).toBe(50));
  it('nunca negativo', () => expect(suggestedReplenishment({ quantity: 200, incoming: 0, minStock: 10, maxStock: 100 })).toBe(0));
  it('sem máximo usa 2× o mínimo', () => expect(suggestedReplenishment({ quantity: 5, incoming: 0, minStock: 10, maxStock: null })).toBe(15));
});
