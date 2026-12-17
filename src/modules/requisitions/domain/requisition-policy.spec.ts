import { AuthContext, Role } from '@/shared/domain/auth-context';
import { AccessDeniedError, BusinessRuleViolationError, InvalidDataError } from '@/shared/domain/errors/domain.error';
import {
  RequisitionFacts,
  assertAction,
  availableActions,
  canSee,
  canSeeSupplyingStock,
  closeBalance,
  isOpenForFulfilment,
  planFulfilment,
  remainingOf,
  revertFulfilment,
} from './requisition-policy';

const actor = (role: Role, userId = 'u-actor'): AuthContext => ({
  userId,
  email: 'x@y.z',
  name: 'X',
  role,
  organizationId: 'org',
  businessUnitId: 'bu-a',
  permissions: [],
  allStockPoints: true,
  stockPointIds: [],
});

const line = (id: string, requestedQty: number, fulfilledQty = 0, closedQty = 0, productId = `p-${id}`) => ({ id, productId, requestedQty, fulfilledQty, closedQty });

const facts = (over: Partial<RequisitionFacts> = {}): RequisitionFacts => ({
  status: 'SUBMITTED',
  number: 'REQ-LDA-2026-000001',
  createdById: 'u-creator',
  requestingStockPointId: 'sp-req',
  supplyingStockPointId: 'sp-sup',
  balanceOpen: false,
  lines: [line('l1', 10), line('l2', 5)],
  ...over,
});

const viewer = (a: AuthContext, points: string[]) => ({ actor: a, accessiblePointIds: new Set(points) });
const requester = viewer(actor('WAREHOUSE_OPERATOR'), ['sp-req']);
const supplier = viewer(actor('STOCK_MANAGER'), ['sp-sup']);

describe('UC-T09 — transições e permissões', () => {
  it('rascunho: só o lado requisitante edita, submete, cancela e elimina', () => {
    const f = facts({ status: 'DRAFT', number: null });
    expect(availableActions(requester, f)).toEqual(['EDIT', 'SUBMIT', 'CANCEL', 'DELETE']);
    expect(availableActions(supplier, f)).toEqual([]);
    expect(canSee(supplier, f)).toBe(false);
    expect(canSee(requester, f)).toBe(true);
  });

  it('submetida: fornecedor analisa, atende e recusa; requisitante cancela e duplica', () => {
    expect(availableActions(supplier, facts())).toEqual(['START_ANALYSIS', 'FULFIL', 'REFUSE']);
    expect(availableActions(requester, facts())).toEqual(['CANCEL', 'DUPLICATE']);
  });

  it('o operador do fornecedor não atende (só gestores)', () => {
    const op = viewer(actor('WAREHOUSE_OPERATOR'), ['sp-sup']);
    expect(availableActions(op, facts())).toEqual([]);
    expect(() => assertAction(op, facts(), 'FULFIL')).toThrow(AccessDeniedError);
  });

  it('depois de um atendimento já não se cancela nem recusa; o saldo fecha-se ou redireciona-se', () => {
    const f = facts({ status: 'PARTIALLY_FULFILLED', balanceOpen: true, lines: [line('l1', 10, 6), line('l2', 5, 5)] });
    expect(availableActions(supplier, f)).toEqual(['FULFIL', 'CLOSE_BALANCE']);
    expect(availableActions(requester, f)).toEqual(['CLOSE_BALANCE', 'REDIRECT', 'DUPLICATE']);
    expect(() => assertAction(requester, f, 'CANCEL')).toThrow(BusinessRuleViolationError);
  });

  it('atendida parcialmente sem saldo em aberto fica concluída', () => {
    const f = facts({ status: 'PARTIALLY_FULFILLED', balanceOpen: false, lines: [line('l1', 10, 6, 4)] });
    expect(isOpenForFulfilment(f)).toBe(false);
    expect(availableActions(supplier, f)).toEqual([]);
    expect(() => assertAction(supplier, f, 'FULFIL')).toThrow(BusinessRuleViolationError);
  });

  it('recusada / cancelada: apenas duplicar', () => {
    expect(availableActions(requester, facts({ status: 'REFUSED' }))).toEqual(['DUPLICATE']);
    expect(availableActions(supplier, facts({ status: 'CANCELLED' }))).toEqual([]);
  });

  it('em análise após reversão (A4) com atendimento ativo: atende e gere o saldo, sem recusar', () => {
    const f = facts({ status: 'IN_ANALYSIS', lines: [line('l1', 10, 4)] });
    expect(availableActions(supplier, f)).toEqual(['FULFIL', 'CLOSE_BALANCE']);
  });
});

describe('UC-T09 — cálculo do atendimento', () => {
  const available = new Map([
    ['p-l1', 100],
    ['p-l2', 3],
  ]);

  it('saldo = pedida − atendida − anulada', () => {
    expect(remainingOf(line('x', 10, 4, 1))).toBe(5);
    expect(remainingOf(line('x', 10, 8, 4))).toBe(0);
  });

  it('atendimento total → Atendida', () => {
    const plan = planFulfilment({
      lines: [line('l1', 10), line('l2', 5)],
      quantities: new Map([
        ['l1', 10],
        ['l2', 5],
      ]),
      available: new Map([
        ['p-l1', 10],
        ['p-l2', 5],
      ]),
      keepBalanceOpen: true,
    });
    expect(plan).toMatchObject({ status: 'FULFILLED', balanceOpen: false, closed: true });
    expect(plan.transferLines).toHaveLength(2);
  });

  it('parcial com saldo em aberto (A3)', () => {
    const plan = planFulfilment({ lines: [line('l1', 10), line('l2', 5)], quantities: new Map([['l1', 6]]), available, keepBalanceOpen: true });
    expect(plan).toMatchObject({ status: 'PARTIALLY_FULFILLED', balanceOpen: true, closed: false });
    expect(plan.transferLines).toEqual([{ lineId: 'l1', productId: 'p-l1', quantity: 6 }]);
    expect(plan.lineUpdates).toEqual([
      { lineId: 'l1', fulfilledQty: 6, closedQty: 0 },
      { lineId: 'l2', fulfilledQty: 0, closedQty: 0 },
    ]);
  });

  it('parcial sem manter o saldo: o restante é anulado', () => {
    const plan = planFulfilment({ lines: [line('l1', 10), line('l2', 5)], quantities: new Map([['l1', 6]]), available, keepBalanceOpen: false });
    expect(plan).toMatchObject({ status: 'PARTIALLY_FULFILLED', balanceOpen: false, closed: true });
    expect(plan.lineUpdates).toEqual([
      { lineId: 'l1', fulfilledQty: 6, closedQty: 4 },
      { lineId: 'l2', fulfilledQty: 0, closedQty: 5 },
    ]);
  });

  it('segundo atendimento do saldo completa a requisição', () => {
    const plan = planFulfilment({ lines: [line('l1', 10, 6), line('l2', 5, 5)], quantities: new Map([['l1', 4]]), available, keepBalanceOpen: true });
    expect(plan.status).toBe('FULFILLED');
  });

  it('recusa quantidades acima do saldo ou do disponível, e atendimento vazio', () => {
    const lines = [line('l1', 10, 6), line('l2', 5)];
    expect(() => planFulfilment({ lines, quantities: new Map([['l1', 5]]), available, keepBalanceOpen: true })).toThrow(/saldo da linha/);
    expect(() => planFulfilment({ lines, quantities: new Map([['l2', 4]]), available, keepBalanceOpen: true })).toThrow(/disponível/);
    expect(() => planFulfilment({ lines, quantities: new Map([['l1', 0]]), available, keepBalanceOpen: true })).toThrow(InvalidDataError);
    expect(() => planFulfilment({ lines, quantities: new Map([['zz', 1]]), available, keepBalanceOpen: true })).toThrow(/inexistente/);
  });

  it('fechar o saldo anula o restante de cada linha', () => {
    expect(closeBalance([line('l1', 10, 6), line('l2', 5, 5)])).toEqual([
      { lineId: 'l1', productId: 'p-l1', closedQty: 4, remaining: 4 },
      { lineId: 'l2', productId: 'p-l2', closedQty: 0, remaining: 0 },
    ]);
  });

  it('A4 — cancelar a remessa retira as suas quantidades do atendido', () => {
    const updates = revertFulfilment([line('l1', 10, 10), line('l2', 5, 3)], new Map([['p-l1', 6], ['p-l2', 3]]));
    expect(updates).toEqual([
      { lineId: 'l1', fulfilledQty: 4 },
      { lineId: 'l2', fulfilledQty: 0 },
    ]);
  });

  it('A4 — nunca deixa o atendido negativo', () => {
    expect(revertFulfilment([line('l1', 10, 2)], new Map([['p-l1', 5]]))).toEqual([{ lineId: 'l1', fulfilledQty: 0 }]);
  });
});

describe('UC-T09 2.2 — quantidade em stock no ponto fornecedor', () => {
  const point = (managers: boolean, operators: boolean) => ({
    id: 'sp-sup',
    requisitionStockVisible: managers,
    requisitionStockVisibleToOperators: operators,
  });

  it('gestor do ponto requisitante: só conta a opção dos gestores', () => {
    const manager = viewer(actor('STOCK_MANAGER'), ['sp-req']);
    expect(canSeeSupplyingStock(manager, point(false, true))).toBe(false);
    expect(canSeeSupplyingStock(manager, point(true, false))).toBe(true);
  });

  it('operador do ponto requisitante: só conta a opção dos operadores', () => {
    expect(canSeeSupplyingStock(requester, point(true, false))).toBe(false);
    expect(canSeeSupplyingStock(requester, point(false, true))).toBe(true);
  });

  it('o Super Admin e quem tem acesso ao ponto fornecedor veem sempre', () => {
    expect(canSeeSupplyingStock(viewer(actor('SUPER_ADMIN'), []), point(false, false))).toBe(true);
    expect(canSeeSupplyingStock(supplier, point(false, false))).toBe(true);
  });

  it('o perfil de consulta sem acesso ao ponto nunca vê a quantidade', () => {
    expect(canSeeSupplyingStock(viewer(actor('VIEWER'), ['sp-req']), point(true, true))).toBe(false);
  });
});
