import { AuthContext, Permission, Role } from '@/shared/domain/auth-context';
import {
  actionDeniedMessage,
  adjustmentActions,
  adjustmentTotal,
  approvalBlocker,
  isAutoApproved,
  lotKey,
  outShortfalls,
  resolveLineLot,
} from './adjustment-policy';

const actor = (role: Role, userId = 'u1', businessUnitId: string | null = 'bu-a', permissions: Permission[] = []): AuthContext => ({
  userId,
  email: 'x@y.z',
  name: 'X',
  role,
  organizationId: 'org',
  businessUnitId,
  permissions,
  allStockPoints: true,
  stockPointIds: [],
});

describe('Ajustes e Quebras (UC-S09) — regras', () => {
  const base = { createdById: 'creator', businessUnitId: 'bu-a' };

  it('rascunho: gestor edita, submete e elimina; operador e consulta não', () => {
    const draft = { ...base, status: 'DRAFT' as const };
    expect(adjustmentActions(actor('STOCK_MANAGER'), draft, true)).toEqual(['EDIT', 'SUBMIT', 'DELETE']);
    expect(adjustmentActions(actor('BU_ADMIN'), draft, true)).toEqual(['EDIT', 'SUBMIT', 'DELETE']);
    expect(adjustmentActions(actor('WAREHOUSE_OPERATOR'), draft, true)).toEqual([]);
    expect(adjustmentActions(actor('VIEWER'), draft, true)).toEqual([]);
    expect(adjustmentActions(actor('STOCK_MANAGER'), draft, false)).toEqual([]);
  });

  it('aprovadores: Admin da UN do ponto, Super Admin, permissão "Aprovar Ajustes"', () => {
    expect(approvalBlocker(actor('BU_ADMIN', 'u', 'bu-a'), base, true)).toBeNull();
    expect(approvalBlocker(actor('BU_ADMIN', 'u', 'bu-b'), base, true)).not.toBeNull();
    expect(approvalBlocker(actor('SUPER_ADMIN', 'u', null), base, true)).toBeNull();
    expect(approvalBlocker(actor('STOCK_MANAGER', 'u'), base, true)).not.toBeNull();
    expect(approvalBlocker(actor('STOCK_MANAGER', 'u', 'bu-a', ['APPROVE_ADJUSTMENTS']), base, true)).toBeNull();
    // com permissão mas sem acesso ao ponto
    expect(approvalBlocker(actor('STOCK_MANAGER', 'u', 'bu-a', ['APPROVE_ADJUSTMENTS']), base, false)).not.toBeNull();
  });

  it('o criador nunca aprova o próprio ajuste (nem Super Admin)', () => {
    const submitted = { ...base, status: 'SUBMITTED' as const };
    const creator = actor('SUPER_ADMIN', 'creator', null);
    expect(approvalBlocker(creator, base, true)).toMatch(/criado por si/);
    expect(adjustmentActions(creator, submitted, true)).toEqual(['CANCEL']);
    expect(adjustmentActions(actor('BU_ADMIN', 'other'), submitted, true)).toEqual(['APPROVE', 'REJECT', 'CANCEL']);
    expect(actionDeniedMessage(creator, submitted, 'APPROVE')).toMatch(/criado por si/);
  });

  it('estados finais não têm ações; mensagens indicam o estado esperado', () => {
    for (const status of ['APPROVED', 'REJECTED', 'CANCELLED'] as const) {
      expect(adjustmentActions(actor('SUPER_ADMIN', 'x', null), { ...base, status }, true)).toEqual([]);
    }
    expect(actionDeniedMessage(actor('BU_ADMIN', 'x'), { ...base, status: 'APPROVED' }, 'APPROVE')).toMatch(/submetidos/);
    expect(actionDeniedMessage(actor('BU_ADMIN', 'x'), { ...base, status: 'SUBMITTED' }, 'EDIT')).toMatch(/rascunhos/);
  });

  it('auto-aprovação só quando o valor é estritamente inferior ao limite (0 = sempre aprovação)', () => {
    expect(isAutoApproved(0, 0)).toBe(false);
    expect(isAutoApproved(100, 0)).toBe(false);
    expect(isAutoApproved(4999.99, 5000)).toBe(true);
    expect(isAutoApproved(5000, 5000)).toBe(false);
    expect(adjustmentTotal([{ quantity: 3, unitCost: 1.25 }, { quantity: 2, unitCost: 10.004 }])).toBe(23.76);
  });

  it('saídas acima do disponível (físico − reservado) e do lote', () => {
    const balances = new Map([
      ['p1', { quantity: 10, reserved: 4 }],
      ['p2', { quantity: 5, reserved: 0 }],
    ]);
    const lots = new Map([[lotKey('p2', 'L1'), 3]]);
    expect(outShortfalls('sp', [{ productId: 'p1', lotNumber: null, quantity: 6 }], balances, lots)).toEqual([]);
    expect(outShortfalls('sp', [{ productId: 'p1', lotNumber: null, quantity: 7 }], balances, lots)).toEqual([
      { stockPointId: 'sp', productId: 'p1', requested: 7, available: 6 },
    ]);
    // duas linhas do mesmo lote são somadas
    const short = outShortfalls(
      'sp',
      [
        { productId: 'p2', lotNumber: 'L1', quantity: 2 },
        { productId: 'p2', lotNumber: 'L1', quantity: 2 },
      ],
      balances,
      lots,
    );
    expect(short).toEqual([{ stockPointId: 'sp', productId: 'p2', lotNumber: 'L1', requested: 4, available: 3 }]);
    // produto sem saldo no ponto
    expect(outShortfalls('sp', [{ productId: 'p9', lotNumber: null, quantity: 1 }], balances, lots)[0]).toMatchObject({ available: 0 });
  });

  it('regras de lote por linha', () => {
    const tracked = { name: 'Leite', tracksExpiry: true };
    const exp = new Date('2026-12-31T00:00:00Z');
    expect(resolveLineLot('OUT', { name: 'Arroz', tracksExpiry: false }, { lotNumber: 'X' }, null)).toEqual({ ok: true, lotNumber: null, expiryDate: null });
    expect(resolveLineLot('OUT', tracked, {}, null)).toMatchObject({ ok: false, code: 'LOT_REQUIRED' });
    expect(resolveLineLot('OUT', tracked, { lotNumber: 'L1' }, null)).toMatchObject({ ok: false, code: 'LOT_UNAVAILABLE' });
    expect(resolveLineLot('OUT', tracked, { lotNumber: ' L1 ' }, { expiryDate: exp })).toEqual({ ok: true, lotNumber: 'L1', expiryDate: exp });
    expect(resolveLineLot('IN', tracked, { lotNumber: 'L2' }, null)).toMatchObject({ ok: false, code: 'LOT_REQUIRED' });
    expect(resolveLineLot('IN', tracked, { lotNumber: 'L2', expiryDate: exp }, null)).toEqual({ ok: true, lotNumber: 'L2', expiryDate: exp });
    expect(resolveLineLot('IN', tracked, { lotNumber: 'L1' }, { expiryDate: exp })).toEqual({ ok: true, lotNumber: 'L1', expiryDate: exp });
    expect(resolveLineLot('IN', tracked, { lotNumber: 'L1', expiryDate: new Date('2027-01-01T00:00:00Z') }, { expiryDate: exp })).toMatchObject({
      ok: false,
      code: 'EXPIRY_MISMATCH',
    });
  });
});
