import { AuthContext, Role } from '@/shared/domain/auth-context';
import { AccessDeniedError, BusinessRuleViolationError } from '@/shared/domain/errors/domain.error';
import {
  TransferFacts,
  approvalRoute,
  assertAction,
  availableActions,
  isOverdue,
  primaryAction,
  resolveTransferType,
} from './transfer-policy';
import { allocateFefo, receiptOutcome, resolutionEffects } from './transfer-stock-rules';

const actor = (role: Role, userId = 'u-actor', businessUnitId: string | null = 'bu-a'): AuthContext => ({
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

const facts = (over: Partial<TransferFacts> = {}): TransferFacts => ({
  status: 'SUBMITTED',
  number: 'REM-A-2026-000001',
  createdById: 'u-creator',
  originStockPointId: 'sp-origin',
  destinationStockPointId: 'sp-dest',
  originBusinessUnitId: 'bu-a',
  destinationBusinessUnitId: 'bu-a',
  originAllowsSelfApproval: false,
  destinationAllowsSelfApproval: false,
  ...over,
});

const viewer = (a: AuthContext, points: string[]) => ({ actor: a, accessiblePointIds: new Set(points) });

describe('Política de remessas', () => {
  it('gestor da origem pode aprovar/rejeitar uma remessa submetida', () => {
    const actions = availableActions(viewer(actor('STOCK_MANAGER'), ['sp-origin']), facts());
    expect(actions).toEqual(expect.arrayContaining(['APPROVE', 'REJECT', 'CANCEL', 'DUPLICATE']));
    expect(primaryAction(actions)).toBe('APPROVE');
  });

  it('segregação de funções: o criador não aprova a própria remessa (UC-T03 A5)', () => {
    const v = viewer(actor('STOCK_MANAGER', 'u-creator'), ['sp-origin']);
    expect(availableActions(v, facts())).not.toContain('APPROVE');
    expect(() => assertAction(v, facts(), 'APPROVE')).toThrow(AccessDeniedError);
    expect(availableActions(v, facts({ originAllowsSelfApproval: true }))).toContain('APPROVE');
    expect(availableActions(v, facts())).toContain('WITHDRAW');
  });

  it('operador expede apenas com acesso à origem e não aprova', () => {
    const op = actor('WAREHOUSE_OPERATOR');
    expect(availableActions(viewer(op, ['sp-origin']), facts({ status: 'APPROVED' }))).toContain('SHIP');
    expect(availableActions(viewer(op, ['sp-dest']), facts({ status: 'APPROVED' }))).not.toContain('SHIP');
    expect(availableActions(viewer(op, ['sp-origin']), facts())).not.toContain('APPROVE');
  });

  it('receção é feita no destino; recusa só pelo gestor do destino', () => {
    const shipped = facts({ status: 'SHIPPED' });
    expect(availableActions(viewer(actor('WAREHOUSE_OPERATOR'), ['sp-dest']), shipped)).toEqual(expect.arrayContaining(['RECEIVE', 'PRINT_GUIDE']));
    expect(availableActions(viewer(actor('WAREHOUSE_OPERATOR'), ['sp-dest']), shipped)).not.toContain('REFUSE');
    expect(availableActions(viewer(actor('STOCK_MANAGER'), ['sp-dest']), shipped)).toContain('REFUSE');
  });

  it('remessa expedida não pode ser cancelada (UC-T07 2.4) — erro de estado, não de permissão', () => {
    const v = viewer(actor('SUPER_ADMIN'), ['sp-origin', 'sp-dest']);
    expect(() => assertAction(v, facts({ status: 'SHIPPED' }), 'CANCEL')).toThrow(BusinessRuleViolationError);
    expect(() => assertAction(v, facts({ status: 'SHIPPED' }), 'CANCEL')).not.toThrow(AccessDeniedError);
  });

  it('aceitação do destino só por gestores do destino (UC-T03 A3)', () => {
    const awaiting = facts({ status: 'AWAITING_DESTINATION', destinationBusinessUnitId: 'bu-b' });
    expect(availableActions(viewer(actor('STOCK_MANAGER'), ['sp-dest']), awaiting)).toEqual(expect.arrayContaining(['ACCEPT', 'DECLINE']));
    expect(availableActions(viewer(actor('STOCK_MANAGER'), ['sp-origin']), awaiting)).not.toContain('ACCEPT');
  });

  it('rascunho nunca submetido pode ser eliminado; com número já não', () => {
    const v = viewer(actor('STOCK_MANAGER', 'u-creator'), ['sp-origin']);
    expect(availableActions(v, facts({ status: 'DRAFT', number: null }))).toContain('DELETE');
    expect(availableActions(v, facts({ status: 'DRAFT' }))).not.toContain('DELETE');
  });

  it('consulta não tem ações', () => {
    expect(availableActions(viewer(actor('VIEWER'), ['sp-origin', 'sp-dest']), facts({ status: 'SHIPPED' }))).toEqual(['PRINT_GUIDE']);
  });

  it('tipo e rota de aprovação (regras 2.1 e 2.2)', () => {
    expect(resolveTransferType('a', 'a')).toBe('INTERNAL');
    expect(resolveTransferType('a', 'b')).toBe('INTER_UNIT');
    expect(resolveTransferType('a', 'b', 'REPLENISHMENT')).toBe('REPLENISHMENT');
    expect(approvalRoute({ sameBusinessUnit: true, originRequiresInternalApproval: false })).toEqual({ autoApprove: true, requiresDestinationApproval: false });
    expect(approvalRoute({ sameBusinessUnit: true, originRequiresInternalApproval: true })).toEqual({ autoApprove: false, requiresDestinationApproval: false });
    expect(approvalRoute({ sameBusinessUnit: false, originRequiresInternalApproval: false })).toEqual({ autoApprove: false, requiresDestinationApproval: true });
  });

  it('remessa atrasada: chegada prevista ultrapassada ou mais de N dias em trânsito', () => {
    const now = new Date('2026-12-09T12:00:00');
    expect(isOverdue('SHIPPED', new Date('2026-12-08T12:00:00'), null, 3, now)).toBe(false);
    expect(isOverdue('SHIPPED', new Date('2026-12-05T12:00:00'), null, 3, now)).toBe(true);
    expect(isOverdue('SHIPPED', new Date('2026-12-08T12:00:00'), new Date('2026-12-08'), 3, now)).toBe(true);
    expect(isOverdue('RECEIVED', new Date('2026-11-01'), null, 3, now)).toBe(false);
  });
});

describe('Regras de stock da tramitação', () => {
  const today = new Date('2026-12-09T10:00:00');
  const lots = [
    { lotNumber: 'B', expiryDate: new Date('2027-03-01'), quantity: 10 },
    { lotNumber: 'X', expiryDate: new Date('2026-12-01'), quantity: 50 },
    { lotNumber: 'A', expiryDate: new Date('2027-01-15'), quantity: 4 },
  ];

  it('FEFO: primeiro a expirar sai primeiro e ignora lotes expirados', () => {
    const r = allocateFefo(lots, 6, today);
    expect(r.allocations.map((a) => [a.lotNumber, a.quantity])).toEqual([['A', 4], ['B', 2]]);
    expect(r.shortfall).toBe(0);
  });

  it('FEFO: indica a falta quando os lotes válidos não chegam', () => {
    expect(allocateFefo(lots, 20, today).shortfall).toBe(6);
  });

  it('conferência: falta, dano e sobra', () => {
    expect(receiptOutcome({ shipped: 10, received: 10, damaged: 0 })).toEqual({ entered: 10, discrepancies: [] });
    expect(receiptOutcome({ shipped: 10, received: 8, damaged: 0 })).toEqual({ entered: 8, discrepancies: [{ type: 'SHORTAGE', quantity: 2 }] });
    expect(receiptOutcome({ shipped: 10, received: 8, damaged: 2 })).toEqual({ entered: 8, discrepancies: [{ type: 'DAMAGE', quantity: 2 }] });
    expect(receiptOutcome({ shipped: 10, received: 12, damaged: 0 })).toEqual({ entered: 10, discrepancies: [{ type: 'SURPLUS', quantity: 2 }] });
    // Produto não previsto (A3): tudo é sobra e nada entra até à decisão.
    expect(receiptOutcome({ shipped: 0, received: 3, damaged: 0 })).toEqual({ entered: 0, discrepancies: [{ type: 'SURPLUS', quantity: 3 }] });
  });

  it('a soma entrada + divergências corresponde ao contado', () => {
    for (const [shipped, received, damaged] of [[10, 9, 2], [10, 5, 8], [7, 0, 0], [5, 9, 1]] as const) {
      const o = receiptOutcome({ shipped, received, damaged });
      const surplus = o.discrepancies.find((d) => d.type === 'SURPLUS')?.quantity ?? 0;
      const shortage = o.discrepancies.find((d) => d.type === 'SHORTAGE')?.quantity ?? 0;
      expect(o.entered + surplus).toBeCloseTo(received);
      // Tudo o que foi expedido ou contado fica explicado: conforme + sobra + dano + falta.
      expect(o.entered + surplus + damaged + shortage).toBeCloseTo(Math.max(shipped, received + damaged));
    }
  });

  it('efeitos das resoluções (UC-T06 3)', () => {
    expect(resolutionEffects('SHORTAGE', 'FOUND_AT_ORIGIN')).toMatchObject({ originIn: true, destinationIn: false });
    expect(resolutionEffects('SHORTAGE', 'COMPLEMENTARY_SHIPMENT')).toMatchObject({ originIn: true, complementaryTransfer: true });
    expect(resolutionEffects('SHORTAGE', 'TRANSIT_LOSS')).toMatchObject({ originIn: false, requiresResponsible: true });
    expect(resolutionEffects('SURPLUS', 'ORIGIN_ERROR_CONFIRMED')).toMatchObject({ originOut: true, destinationIn: true });
    expect(resolutionEffects('SURPLUS', 'RETURN_TO_ORIGIN')).toMatchObject({ returnTransfer: false, originIn: false });
    expect(resolutionEffects('DAMAGE', 'RETURN_TO_ORIGIN')).toMatchObject({ returnTransfer: true });
    expect(resolutionEffects('DAMAGE', 'ACCEPT_DAMAGED')).toMatchObject({ destinationIn: true });
    expect(() => resolutionEffects('DAMAGE', 'FOUND_AT_ORIGIN')).toThrow();
  });
});
