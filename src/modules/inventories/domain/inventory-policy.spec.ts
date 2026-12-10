import { AuthContext, Role } from '@/shared/domain/auth-context';
import {
  InventoryAccessState,
  adjustmentOf,
  approvalBlockedReason,
  canCount,
  canTransition,
  defaultBlockMovements,
  generateLines,
  inventoryActions,
  missingReasons,
  reconcileLine,
  reconciliationTotals,
  requiresApproval,
  seesSystemQty,
  snapshotQty,
  uncountedQty,
} from './inventory-policy';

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

const state = (s: Partial<InventoryAccessState>): InventoryAccessState => ({
  status: 'DRAFT',
  businessUnitId: 'bu-a',
  counterIds: [],
  countedByIds: [],
  ...s,
});

describe('Inventário — estados e perfis', () => {
  it('transições permitidas (Estados, A2, A3)', () => {
    expect(canTransition('DRAFT', 'COUNTING')).toBe(true);
    expect(canTransition('COUNTING', 'REVIEW')).toBe(true);
    expect(canTransition('REVIEW', 'COUNTING')).toBe(true); // recontagem
    expect(canTransition('REVIEW', 'PENDING_APPROVAL')).toBe(true);
    expect(canTransition('PENDING_APPROVAL', 'REVIEW')).toBe(true); // devolvido
    expect(canTransition('PENDING_APPROVAL', 'REGULARIZED')).toBe(true);
    expect(canTransition('DRAFT', 'REGULARIZED')).toBe(false);
    expect(canTransition('REGULARIZED', 'CANCELLED')).toBe(false);
    expect(canTransition('CANCELLED', 'DRAFT')).toBe(false);
  });

  it('gestor abre, inicia e cancela; operador e consulta não', () => {
    expect(inventoryActions(actor('STOCK_MANAGER'), state({ status: 'DRAFT' }), true)).toEqual(['EDIT', 'START', 'CANCEL']);
    expect(inventoryActions(actor('WAREHOUSE_OPERATOR'), state({ status: 'DRAFT' }), true)).toEqual([]);
    expect(inventoryActions(actor('VIEWER'), state({ status: 'COUNTING' }), true)).toEqual([]);
    expect(inventoryActions(actor('STOCK_MANAGER'), state({ status: 'DRAFT' }), false)).toEqual([]);
  });

  it('contadores atribuídos: só esses operadores (e os gestores) contam', () => {
    expect(canCount(actor('WAREHOUSE_OPERATOR', 'op1'), [])).toBe(true);
    expect(canCount(actor('WAREHOUSE_OPERATOR', 'op1'), ['op2'])).toBe(false);
    expect(canCount(actor('WAREHOUSE_OPERATOR', 'op2'), ['op2'])).toBe(true);
    expect(canCount(actor('STOCK_MANAGER', 'gx'), ['op2'])).toBe(true);
    expect(canCount(actor('VIEWER'), [])).toBe(false);
    const counting = state({ status: 'COUNTING', counterIds: ['op2'] });
    expect(inventoryActions(actor('WAREHOUSE_OPERATOR', 'op1'), counting, true)).toEqual([]);
    expect(inventoryActions(actor('WAREHOUSE_OPERATOR', 'op2'), counting, true)).toEqual(['COUNT', 'ADD_LINE']);
    expect(inventoryActions(actor('STOCK_MANAGER'), counting, true)).toEqual(['COUNT', 'ADD_LINE', 'CLOSE_COUNT', 'CANCEL']);
  });

  it('em revisão o gestor pede recontagem, regulariza ou cancela', () => {
    expect(inventoryActions(actor('STOCK_MANAGER'), state({ status: 'REVIEW' }), true)).toEqual(['RECOUNT', 'REGULARIZE', 'CANCEL']);
    expect(inventoryActions(actor('WAREHOUSE_OPERATOR'), state({ status: 'REVIEW' }), true)).toEqual([]);
    expect(inventoryActions(actor('STOCK_MANAGER'), state({ status: 'REGULARIZED' }), true)).toEqual([]);
  });

  it('aprovação: Admin da UN do inventário ou Super Admin; quem contou não aprova (regra 3)', () => {
    const pending = state({ status: 'PENDING_APPROVAL', countedByIds: ['adm-counter'] });
    expect(inventoryActions(actor('BU_ADMIN', 'adm', 'bu-a'), pending, true)).toEqual(['APPROVE', 'RETURN', 'CANCEL']);
    expect(inventoryActions(actor('BU_ADMIN', 'adm', 'bu-b'), pending, true)).toEqual(['CANCEL']);
    expect(inventoryActions(actor('SUPER_ADMIN', 'sa', null), pending, true)).toEqual(['APPROVE', 'RETURN', 'CANCEL']);
    expect(inventoryActions(actor('STOCK_MANAGER'), pending, true)).toEqual(['CANCEL']);
    expect(inventoryActions(actor('BU_ADMIN', 'adm-counter', 'bu-a'), pending, true)).toEqual(['CANCEL']);
    expect(approvalBlockedReason(actor('BU_ADMIN', 'adm-counter', 'bu-a'), pending)).toMatch(/segregação/);
    expect(approvalBlockedReason(actor('STOCK_MANAGER'), pending)).toMatch(/Administrador da UN/);
    expect(approvalBlockedReason(actor('BU_ADMIN', 'adm', 'bu-a'), pending)).toBeNull();
  });

  it('contagem às cegas oculta a quantidade do sistema ao operador durante a contagem', () => {
    const blind = { status: 'COUNTING' as const, blindCount: true };
    expect(seesSystemQty(actor('WAREHOUSE_OPERATOR'), blind)).toBe(false);
    expect(seesSystemQty(actor('STOCK_MANAGER'), blind)).toBe(true);
    expect(seesSystemQty(actor('WAREHOUSE_OPERATOR'), { ...blind, blindCount: false })).toBe(true);
    expect(seesSystemQty(actor('WAREHOUSE_OPERATOR'), { status: 'REVIEW', blindCount: true })).toBe(true);
    expect(seesSystemQty(actor('STOCK_MANAGER'), { status: 'DRAFT', blindCount: false })).toBe(false);
  });

  it('bloqueio de movimentos por omissão só no inventário Total', () => {
    expect(defaultBlockMovements('TOTAL')).toBe(true);
    expect(defaultBlockMovements('CATEGORY')).toBe(false);
    expect(defaultBlockMovements('CYCLIC')).toBe(false);
  });
});

describe('Inventário — linhas e snapshot', () => {
  const lots = [
    { productId: 'p2', lotNumber: 'L2', expiryDate: new Date('2027-03-01'), quantity: 4 },
    { productId: 'p2', lotNumber: 'L1', expiryDate: new Date('2027-01-01'), quantity: 6 },
    { productId: 'p2', lotNumber: 'L0', expiryDate: new Date('2026-12-31'), quantity: 0 },
  ];

  it('gera uma linha por lote com stock e uma sem lote para o excedente', () => {
    const lines = generateLines(
      [
        { id: 'p1', tracksExpiry: false },
        { id: 'p2', tracksExpiry: true },
        { id: 'p3', tracksExpiry: true },
      ],
      new Map([
        ['p1', 10],
        ['p2', 12],
        ['p3', 0],
      ]),
      lots,
    );
    expect(lines.map((l) => `${l.productId}:${l.lotNumber ?? '-'}`)).toEqual(['p1:-', 'p2:L1', 'p2:L2', 'p2:-', 'p3:-']);
  });

  it('sem excedente não cria a linha sem lote', () => {
    const lines = generateLines([{ id: 'p2', tracksExpiry: true }], new Map([['p2', 10]]), lots);
    expect(lines.map((l) => l.lotNumber)).toEqual(['L1', 'L2']);
  });

  it('snapshot: lote, saldo, e saldo menos lotes para a linha sem lote', () => {
    expect(snapshotQty({ productId: 'p2', lotNumber: 'L1' }, true, 12, lots)).toBe(6);
    expect(snapshotQty({ productId: 'p2', lotNumber: 'LX' }, true, 12, lots)).toBe(0);
    expect(snapshotQty({ productId: 'p2', lotNumber: null }, true, 12, lots)).toBe(2);
    expect(snapshotQty({ productId: 'p2', lotNumber: null }, true, 8, lots)).toBe(0);
    expect(snapshotQty({ productId: 'p1', lotNumber: null }, false, 7.5, lots)).toBe(7.5);
  });
});

describe('Inventário — apuramento e regularização', () => {
  it('linhas não contadas (A1)', () => {
    expect(uncountedQty('KEEP_SYSTEM', 8)).toBe(8);
    expect(uncountedQty('ZERO', 8)).toBe(0);
  });

  it('diferença em unidades, valor e percentagem com tolerância', () => {
    expect(reconcileLine({ systemQty: 100, countedQty: 96, unitCost: 250 }, 5)).toEqual({ diffQty: -4, diffValue: -1000, diffPct: -4, flagged: false });
    expect(reconcileLine({ systemQty: 100, countedQty: 94, unitCost: 250 }, 5)).toEqual({ diffQty: -6, diffValue: -1500, diffPct: -6, flagged: true });
    expect(reconcileLine({ systemQty: 20, countedQty: 21, unitCost: 10.5 }, 5)).toEqual({ diffQty: 1, diffValue: 10.5, diffPct: 5, flagged: false });
    // Stock encontrado sem existir no sistema é sempre destacado.
    expect(reconcileLine({ systemQty: 0, countedQty: 3, unitCost: 10 }, 50)).toEqual({ diffQty: 3, diffValue: 30, diffPct: null, flagged: true });
    expect(reconcileLine({ systemQty: 0, countedQty: 0, unitCost: 10 }, 5)).toEqual({ diffQty: 0, diffValue: 0, diffPct: 0, flagged: false });
    expect(reconcileLine({ systemQty: 1.1, countedQty: 1.3, unitCost: 3 }, 5).diffQty).toBe(0.2);
  });

  it('totais e limite de aprovação (passo 10)', () => {
    const totals = reconciliationTotals([
      reconcileLine({ systemQty: 100, countedQty: 94, unitCost: 250 }, 5),
      reconcileLine({ systemQty: 10, countedQty: 12, unitCost: 100 }, 5),
      reconcileLine({ systemQty: 5, countedQty: 5, unitCost: 100 }, 5),
    ]);
    expect(totals).toEqual({ lines: 3, withDifference: 2, flagged: 2, positiveValue: 200, negativeValue: 1500, netValue: -1300, absValue: 1700 });
    expect(requiresApproval(totals.absValue, 1700)).toBe(false);
    expect(requiresApproval(totals.absValue, 1699.99)).toBe(true);
  });

  it('motivo obrigatório nas linhas destacadas com diferença', () => {
    const lines = [
      { id: 'a', flagged: true, diffQty: -6, reason: null },
      { id: 'b', flagged: true, diffQty: 2, reason: 'Quebra no armazém' },
      { id: 'c', flagged: false, diffQty: -1, reason: null },
      { id: 'd', flagged: true, diffQty: 1, reason: ' x ' },
    ];
    expect(missingReasons(lines)).toEqual(['a', 'd']);
  });

  it('movimento de ajuste = contado − sistema', () => {
    expect(adjustmentOf({ systemQty: 10, countedQty: 12 })).toEqual({ direction: 'IN', quantity: 2 });
    expect(adjustmentOf({ systemQty: 10, countedQty: 7.5 })).toEqual({ direction: 'OUT', quantity: 2.5 });
    expect(adjustmentOf({ systemQty: 10, countedQty: 10 })).toBeNull();
  });
});
