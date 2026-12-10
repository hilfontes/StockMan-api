import { periodDays, turnoverOf } from '../management/turnover';
import { accuracyOf, inventoryStatuses, isAccurateLine } from './inventory-metrics';

describe('Exatidão de Inventário', () => {
  const line = (systemQty: number, countedQty: number, unitCost = 10, tolerancePct = 5) => ({ systemQty, countedQty, unitCost, tolerancePct });

  it('linha sem diferença: exata ou, com tolerância, dentro da tolerância da UN', () => {
    expect(isAccurateLine(line(100, 100), false)).toBe(true);
    expect(isAccurateLine(line(100, 97), false)).toBe(false);
    expect(isAccurateLine(line(100, 97), true)).toBe(true);
    expect(isAccurateLine(line(100, 90), true)).toBe(false);
    // stock encontrado sem existir no sistema: nunca dentro da tolerância
    expect(isAccurateLine(line(0, 2), true)).toBe(false);
    expect(isAccurateLine(line(0, 0), true)).toBe(true);
  });

  it('% de linhas sem diferença e exatidão em valor', () => {
    const r = accuracyOf([line(100, 100), line(50, 40), line(10, 12), line(0, 0)], false);
    expect(r).toEqual({
      lines: 4,
      accurate: 2,
      withDifference: 2,
      accuracyPct: 50,
      systemValue: 1600,
      absDifferenceValue: 120,
      valueAccuracyPct: 92.5,
    });
    expect(accuracyOf([], false).accuracyPct).toBeNull();
  });

  it('estados considerados', () => {
    expect(inventoryStatuses(false)).toEqual(['REGULARIZED']);
    expect(inventoryStatuses(true)).toEqual(['REGULARIZED', 'REVIEW', 'PENDING_APPROVAL']);
  });
});

describe('Indicadores por UN — rotação', () => {
  it('stock médio reconstruído a partir do valor atual e dos movimentos posteriores', () => {
    // hoje 1000; desde o início do período entrou líquido +200 (início 800); fim = hoje (net 0)
    const r = turnoverOf({ consumptionValue: 1800, currentValue: 1000, netSinceStart: 200, netSinceEnd: 0, days: 30 });
    expect(r).toEqual({ openingValue: 800, closingValue: 1000, averageValue: 900, turnover: 2, coverageDays: 15 });
  });

  it('sem stock ou sem consumo', () => {
    expect(turnoverOf({ consumptionValue: 10, currentValue: 0, netSinceStart: 0, netSinceEnd: 0, days: 30 }).turnover).toBeNull();
    expect(turnoverOf({ consumptionValue: 0, currentValue: 100, netSinceStart: 0, netSinceEnd: 0, days: 30 }).coverageDays).toBeNull();
  });

  it('dias do período (inclusivo)', () => {
    expect(periodDays('2026-11-01', '2026-11-30')).toBe(30);
    expect(periodDays('2026-12-10', '2026-12-10')).toBe(1);
  });
});
