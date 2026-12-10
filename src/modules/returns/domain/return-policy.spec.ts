import { AuthContext, Role } from '@/shared/domain/auth-context';
import {
  SupplierReturnFacts,
  actionExistsInStatus,
  canReturnTransfer,
  exceedingLimits,
  lotKey,
  returnTotal,
  returnableQuantity,
  stockExcesses,
  submissionStatus,
  supplierReturnActions,
  transferReturnAutoApproves,
  transferReturnable,
} from './return-policy';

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

const ret = (over: Partial<SupplierReturnFacts> = {}): SupplierReturnFacts => ({ status: 'DRAFT', createdById: 'u-creator', businessUnitId: 'bu-a', ...over });

describe('UC-T10 — ações da devolução a fornecedor', () => {
  it('rascunho: gestor edita, submete e cancela; operador e consulta não', () => {
    expect(supplierReturnActions(actor('STOCK_MANAGER'), ret(), true)).toEqual(['EDIT', 'SUBMIT', 'CANCEL']);
    expect(supplierReturnActions(actor('WAREHOUSE_OPERATOR'), ret(), true)).toEqual([]);
    expect(supplierReturnActions(actor('VIEWER'), ret(), true)).toEqual([]);
  });

  it('sem acesso ao ponto não há ações', () => {
    expect(supplierReturnActions(actor('SUPER_ADMIN'), ret(), false)).toEqual([]);
  });

  it('aprovação acima do limite: Admin da UN do ponto ou Super Admin, nunca o criador', () => {
    const pending = ret({ status: 'PENDING_APPROVAL' });
    expect(supplierReturnActions(actor('BU_ADMIN'), pending, true)).toEqual(['APPROVE', 'REJECT', 'CANCEL']);
    expect(supplierReturnActions(actor('SUPER_ADMIN', 'u-x', null), pending, true)).toContain('APPROVE');
    // Admin de outra UN
    expect(supplierReturnActions(actor('BU_ADMIN', 'u-x', 'bu-b'), pending, true)).not.toContain('APPROVE');
    // Gestor de Stock não aprova
    expect(supplierReturnActions(actor('STOCK_MANAGER'), pending, true)).toEqual(['CANCEL']);
    // Segregação de funções
    expect(supplierReturnActions(actor('BU_ADMIN', 'u-creator'), pending, true)).toEqual(['CANCEL']);
  });

  it('aprovada: operador expede; gestor também pode cancelar', () => {
    const approved = ret({ status: 'APPROVED' });
    expect(supplierReturnActions(actor('WAREHOUSE_OPERATOR'), approved, true)).toEqual(['SHIP']);
    expect(supplierReturnActions(actor('STOCK_MANAGER'), approved, true)).toEqual(['SHIP', 'CANCEL']);
  });

  it('expedida: resolução pelo gestor; nota imprimível; já não cancela', () => {
    const shipped = ret({ status: 'SHIPPED' });
    expect(supplierReturnActions(actor('STOCK_MANAGER'), shipped, true)).toEqual(['RESOLVE', 'PRINT']);
    expect(supplierReturnActions(actor('VIEWER'), shipped, true)).toEqual(['PRINT']);
    expect(actionExistsInStatus('SHIPPED', 'CANCEL')).toBe(false);
  });

  it('estados finais sem ações', () => {
    expect(supplierReturnActions(actor('SUPER_ADMIN'), ret({ status: 'CANCELLED' }), true)).toEqual([]);
    expect(supplierReturnActions(actor('SUPER_ADMIN'), ret({ status: 'REJECTED' }), true)).toEqual([]);
  });

  it('distingue ação inexistente no estado de falta de permissão', () => {
    expect(actionExistsInStatus('PENDING_APPROVAL', 'APPROVE')).toBe(true);
    expect(actionExistsInStatus('DRAFT', 'APPROVE')).toBe(false);
    expect(actionExistsInStatus('APPROVED', 'SHIP')).toBe(true);
  });
});

describe('UC-T10 5 — limite de aprovação da UN', () => {
  it('acima do limite aguarda aprovação; igual ou abaixo segue para expedição', () => {
    expect(submissionStatus(100_000.01, 100_000)).toBe('PENDING_APPROVAL');
    expect(submissionStatus(100_000, 100_000)).toBe('APPROVED');
    expect(submissionStatus(10, 100_000)).toBe('APPROVED');
    expect(submissionStatus(1, 0)).toBe('PENDING_APPROVAL');
  });

  it('valor total = Σ quantidade × custo, arredondado ao cêntimo', () => {
    expect(returnTotal([{ quantity: 3, unitCost: 1.005 }, { quantity: 2.5, unitCost: 100 }])).toBe(253.02);
  });
});

describe('UC-T10 — limite de quantidade face ao documento original', () => {
  it('devolvível = recebido − já devolvido, nunca negativo', () => {
    expect(returnableQuantity(10, 3)).toBe(7);
    expect(returnableQuantity(10, 10)).toBe(0);
    expect(returnableQuantity(5, 8)).toBe(0);
    expect(returnableQuantity(1.1, 0.2)).toBe(0.9);
  });

  it('soma linhas da mesma chave antes de comparar', () => {
    const limits = new Map([
      ['rl-1', 5],
      ['rl-2', 2],
    ]);
    expect(
      exceedingLimits(
        [
          { key: 'rl-1', quantity: 3 },
          { key: 'rl-1', quantity: 2 },
          { key: 'rl-2', quantity: 2.5 },
          { key: 'rl-3', quantity: 1 },
        ],
        limits,
      ),
    ).toEqual([
      { key: 'rl-2', requested: 2.5, returnable: 2 },
      { key: 'rl-3', requested: 1, returnable: 0 },
    ]);
  });
});

describe('UC-T10 — stock não negativo', () => {
  it('compara com o disponível (físico − reservado) e com a quantidade do lote', () => {
    const balances = new Map([
      ['p1', { quantity: 10, reserved: 4 }],
      ['p2', { quantity: 5, reserved: 0 }],
    ]);
    const lots = new Map([[lotKey('p2', 'L1'), 2]]);
    expect(
      stockExcesses(
        [
          { productId: 'p1', lotNumber: null, quantity: 7 },
          { productId: 'p2', lotNumber: 'L1', quantity: 3 },
          { productId: 'p3', lotNumber: null, quantity: 1 },
        ],
        balances,
        lots,
      ),
    ).toEqual([
      { productId: 'p1', lotNumber: null, requested: 7, available: 6 },
      { productId: 'p3', lotNumber: null, requested: 1, available: 0 },
      { productId: 'p2', lotNumber: 'L1', requested: 3, available: 2 },
    ]);
  });

  it('dentro dos limites não há excessos', () => {
    expect(stockExcesses([{ productId: 'p1', lotNumber: null, quantity: 6 }], new Map([['p1', { quantity: 10, reserved: 4 }]]), new Map())).toEqual([]);
  });
});

describe('UC-T10 — retorno ao ponto de origem', () => {
  it('só remessas recebidas/fechadas e que não sejam elas próprias retornos', () => {
    expect(canReturnTransfer({ status: 'RECEIVED', type: 'INTERNAL' })).toBe(true);
    expect(canReturnTransfer({ status: 'RECEIVED_WITH_DISCREPANCIES', type: 'INTER_UNIT' })).toBe(true);
    expect(canReturnTransfer({ status: 'CLOSED', type: 'REPLENISHMENT' })).toBe(true);
    expect(canReturnTransfer({ status: 'SHIPPED', type: 'INTERNAL' })).toBe(false);
    expect(canReturnTransfer({ status: 'CLOSED', type: 'RETURN' })).toBe(false);
  });

  it('dispensa aprovação só para Danificado/Enviado por engano e se a UN o permitir', () => {
    expect(transferReturnAutoApproves('DAMAGED', true)).toBe(true);
    expect(transferReturnAutoApproves('WRONG_SHIPMENT', true)).toBe(true);
    expect(transferReturnAutoApproves('REFUSED', true)).toBe(false);
    expect(transferReturnAutoApproves('OTHER', true)).toBe(false);
    expect(transferReturnAutoApproves('DAMAGED', false)).toBe(false);
  });

  it('devolvível por produto/lote = recebido − retornos anteriores', () => {
    const map = transferReturnable(
      [
        { productId: 'p1', lotNumber: null, receivedQty: 10 },
        { productId: 'p2', lotNumber: 'A', receivedQty: 4 },
        { productId: 'p2', lotNumber: 'B', receivedQty: 6 },
        { productId: 'p1', lotNumber: null, receivedQty: 2 },
      ],
      [
        { productId: 'p1', lotNumber: null, quantity: 5 },
        { productId: 'p2', lotNumber: 'B', quantity: 6 },
        { productId: 'p2', lotNumber: 'A', quantity: 1.5 },
      ],
    );
    expect(map.get(lotKey('p1', null))).toBe(7);
    expect(map.get(lotKey('p2', 'A'))).toBe(2.5);
    expect(map.get(lotKey('p2', 'B'))).toBe(0);
    expect(map.has(lotKey('p3', null))).toBe(false);
  });
});
