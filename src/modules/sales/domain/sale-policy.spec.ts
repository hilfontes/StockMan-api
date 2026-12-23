import { AuthContext, Permission, Role } from '@/shared/domain/auth-context';
import { canCancelSales, canSell, invoiceNumber, lineAmounts, saleActions, saleTotals, taxRateFor } from './sale-policy';

const actor = (role: Role, permissions: Permission[] = []): AuthContext => ({
  userId: 'u1',
  email: 'u@x',
  name: 'U',
  role,
  organizationId: 'o1',
  businessUnitId: role === 'SUPER_ADMIN' ? null : 'b1',
  permissions,
  allStockPoints: false,
  stockPointIds: ['p1'],
});

describe('quem vende', () => {
  it('só com a permissão "Vender" (o Super Admin vende sempre)', () => {
    expect(canSell(actor('SUPER_ADMIN'))).toBe(true);
    for (const role of ['BU_ADMIN', 'STOCK_MANAGER', 'WAREHOUSE_OPERATOR'] as Role[]) {
      expect(canSell(actor(role))).toBe(false);
      expect(canSell(actor(role, ['SELL']))).toBe(true);
    }
    expect(canSell(actor('VIEWER', ['SELL']))).toBe(false);
    expect(canSell(actor('PLATFORM_ADMIN', ['SELL']))).toBe(false);
  });

  it('o Operador vende mas não anula; o Gestor com "Vender" anula', () => {
    expect(canCancelSales(actor('WAREHOUSE_OPERATOR', ['SELL']))).toBe(false);
    expect(canCancelSales(actor('STOCK_MANAGER', ['SELL']))).toBe(true);
    expect(canCancelSales(actor('STOCK_MANAGER'))).toBe(false);
    expect(saleActions(actor('WAREHOUSE_OPERATOR', ['SELL']), { status: 'ISSUED' })).toEqual([]);
    expect(saleActions(actor('STOCK_MANAGER', ['SELL']), { status: 'ISSUED' })).toEqual(['CANCEL']);
    expect(saleActions(actor('STOCK_MANAGER', ['SELL']), { status: 'CANCELLED' })).toEqual([]);
  });
});

describe('valores da venda', () => {
  it('preços com IVA: o total é o preço e o IVA é extraído', () => {
    // 2 × 11 400 com IVA de 14% = 22 800 → base 20 000 + IVA 2 800
    expect(lineAmounts({ quantity: 2, unitPrice: 11400, discountPct: 0, taxRate: 14 }, true)).toEqual({
      discount: 0,
      netAmount: 20000,
      taxAmount: 2800,
      total: 22800,
    });
  });

  it('preços sem IVA: o IVA é acrescentado', () => {
    expect(lineAmounts({ quantity: 3, unitPrice: 1000, discountPct: 0, taxRate: 14 }, false)).toEqual({
      discount: 0,
      netAmount: 3000,
      taxAmount: 420,
      total: 3420,
    });
  });

  it('desconto em percentagem antes do IVA', () => {
    const l = lineAmounts({ quantity: 10, unitPrice: 16000, discountPct: 5, taxRate: 14 }, false);
    expect(l).toEqual({ discount: 8000, netAmount: 152000, taxAmount: 21280, total: 173280 });
  });

  it('isento de IVA (taxa 0)', () => {
    expect(lineAmounts({ quantity: 1, unitPrice: 999.99, discountPct: 0, taxRate: 0 }, true)).toEqual({
      discount: 0,
      netAmount: 999.99,
      taxAmount: 0,
      total: 999.99,
    });
  });

  it('a base mais o IVA dá sempre o total, com arredondamento ao cêntimo', () => {
    for (const [q, p, d, t] of [
      [3, 333.33, 0, 14],
      [7, 1234.567, 12.5, 7],
      [0.5, 99.99, 3, 5],
    ]) {
      for (const inc of [true, false]) {
        const l = lineAmounts({ quantity: q, unitPrice: p, discountPct: d, taxRate: t }, inc);
        expect(Math.round((l.netAmount + l.taxAmount) * 100)).toBe(Math.round(l.total * 100));
      }
    }
  });

  it('totais da venda somam as linhas', () => {
    const lines = [
      lineAmounts({ quantity: 2, unitPrice: 11400, discountPct: 0, taxRate: 14 }, true),
      lineAmounts({ quantity: 1, unitPrice: 5000, discountPct: 10, taxRate: 0 }, true),
    ];
    expect(saleTotals(lines)).toEqual({ discountTotal: 500, netTotal: 24500, taxTotal: 2800, total: 27300 });
  });

  it('taxa do produto prevalece sobre a da UN', () => {
    expect(taxRateFor(5, 14)).toBe(5);
    expect(taxRateFor(0, 14)).toBe(0);
    expect(taxRateFor(null, 14)).toBe(14);
  });
});

describe('invoiceNumber', () => {
  it('formata FT <ano>/<sequência com 6 algarismos>', () => {
    expect(invoiceNumber(2026, 123)).toBe('FT 2026/000123');
    expect(invoiceNumber(2027, 1)).toBe('FT 2027/000001');
  });
});
