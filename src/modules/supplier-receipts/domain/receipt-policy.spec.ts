import { AuthContext, Role } from '@/shared/domain/auth-context';
import { costVariancePct, lineWarnings, receiptActions, weightedCost } from './receipt-policy';

const actor = (role: Role, userId = 'u1', businessUnitId: string | null = 'bu-a'): AuthContext => ({
  userId,
  email: 'x@y.z',
  name: 'X',
  role,
  organizationId: 'org',
  businessUnitId,
  permissions: [],
  allStockPoints: true,
  stockPointIds: [],
});

describe('Receção de fornecedor — regras', () => {
  const base = { createdById: 'u-creator', businessUnitId: 'bu-a' };

  it('operador confere e confirma; só o gestor aprova diferenças de custo', () => {
    expect(receiptActions(actor('WAREHOUSE_OPERATOR'), { ...base, status: 'IN_PROGRESS' }, true)).toEqual(['EDIT', 'CONFIRM']);
    expect(receiptActions(actor('WAREHOUSE_OPERATOR'), { ...base, status: 'PENDING_APPROVAL' }, true)).toEqual([]);
    expect(receiptActions(actor('STOCK_MANAGER'), { ...base, status: 'PENDING_APPROVAL' }, true)).toContain('APPROVE');
    expect(receiptActions(actor('STOCK_MANAGER'), { ...base, status: 'IN_PROGRESS' }, false)).toEqual([]);
  });

  it('anulação de receção confirmada só pelo Admin da UN do ponto ou Super Admin (A5)', () => {
    const confirmed = { ...base, status: 'CONFIRMED' as const };
    expect(receiptActions(actor('BU_ADMIN', 'u', 'bu-a'), confirmed, true)).toEqual(['VOID']);
    expect(receiptActions(actor('BU_ADMIN', 'u', 'bu-b'), confirmed, true)).toEqual([]);
    expect(receiptActions(actor('STOCK_MANAGER'), confirmed, true)).toEqual([]);
    expect(receiptActions(actor('SUPER_ADMIN', 'u', null), confirmed, true)).toEqual(['VOID']);
  });

  it('variação de custo e validade curta geram alertas', () => {
    expect(costVariancePct(115, 100)).toBe(15);
    expect(costVariancePct(90, 100)).toBe(-10);
    expect(costVariancePct(10, 0)).toBeNull();
    const today = new Date('2026-12-09');
    const w = lineWarnings(
      { unitCost: 115, expiryDate: new Date('2026-12-20'), quantity: 5 },
      { costPrice: 100 },
      { costVarianceAlertPct: 10, minShelfLifeDays: 30 },
      today,
    );
    expect(w.map((x) => x.code)).toEqual(['COST_VARIANCE', 'SHORT_SHELF_LIFE']);
    expect(lineWarnings({ unitCost: 105, expiryDate: null, quantity: 5 }, { costPrice: 100 }, { costVarianceAlertPct: 10, minShelfLifeDays: 30 }, today)).toEqual([]);
  });

  it('custo médio ponderado para atualizar o preço de custo', () => {
    expect(weightedCost([{ quantity: 10, unitCost: 100 }, { quantity: 30, unitCost: 200 }])).toBe(175);
    expect(weightedCost([])).toBeNull();
  });
});
