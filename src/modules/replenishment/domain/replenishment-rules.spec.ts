import { OriginCandidate, chooseSuggestedOrigin, daysLeft, roundUpToPackaging, suggestedQuantity } from './replenishment-rules';

const candidate = (over: Partial<OriginCandidate>): OriginCandidate => ({
  stockPointId: 'sp-x',
  name: 'Ponto X',
  businessUnitId: 'bu-a',
  businessUnitName: 'UN A',
  active: true,
  canSendTransfers: true,
  available: 0,
  minStock: 0,
  requisitionStockVisible: false,
  requisitionStockVisibleToOperators: false,
  ...over,
});

describe('UC-S11 — quantidade sugerida', () => {
  it('arredonda para cima à menor embalagem com fator > 1', () => {
    expect(roundUpToPackaging(13, [12, 24])).toBe(24);
    expect(roundUpToPackaging(24, [24, 12])).toBe(24);
    expect(roundUpToPackaging(25, [1, 12])).toBe(36);
  });

  it('sem embalagens alternativas mantém a quantidade; nunca negativa', () => {
    expect(roundUpToPackaging(13.5, [])).toBe(13.5);
    expect(roundUpToPackaging(13, [1])).toBe(13);
    expect(roundUpToPackaging(-4, [12])).toBe(0);
    expect(roundUpToPackaging(0, [12])).toBe(0);
  });

  it('Máximo − (Stock + A Receber), arredondado à embalagem', () => {
    expect(suggestedQuantity({ quantity: 10, incoming: 5, minStock: 20, maxStock: 100, packagingFactors: [12] })).toBe(96);
    expect(suggestedQuantity({ quantity: 10, incoming: 5, minStock: 20, maxStock: 100, packagingFactors: [] })).toBe(85);
  });

  it('sem máximo usa 2× o mínimo; stock negativo conta como zero', () => {
    expect(suggestedQuantity({ quantity: -3, incoming: 0, minStock: 10, maxStock: null, packagingFactors: [] })).toBe(20);
  });

  it('nada a sugerir quando o trânsito já cobre o máximo', () => {
    expect(suggestedQuantity({ quantity: 5, incoming: 200, minStock: 20, maxStock: 100, packagingFactors: [6] })).toBe(0);
  });

  it('dias restantes = disponível / consumo diário (sem consumo → null)', () => {
    expect(daysLeft(30, 3)).toBe(10);
    expect(daysLeft(-5, 3)).toBe(0);
    expect(daysLeft(30, 0)).toBeNull();
  });
});

describe('UC-S11 passo 5 — origem sugerida', () => {
  const alertPoint = { stockPointId: 'sp-alert', businessUnitId: 'bu-a' };

  it('prefere o ponto da mesma UN com maior excedente', () => {
    const origin = chooseSuggestedOrigin({
      alertPoint,
      candidates: [
        candidate({ stockPointId: 'sp-1', name: 'A1', available: 50, minStock: 10 }),
        candidate({ stockPointId: 'sp-2', name: 'A2', available: 80, minStock: 10 }),
        candidate({ stockPointId: 'sp-b', name: 'B1', businessUnitId: 'bu-b', available: 500, minStock: 0 }),
      ],
      preferredSupplier: { id: 'sup', name: 'Fornecedor' },
    });
    expect(origin).toMatchObject({ kind: 'POINT', id: 'sp-2', surplus: 70, sameBusinessUnit: true });
  });

  it('sem excedente na mesma UN, usa outra UN da Organização', () => {
    const origin = chooseSuggestedOrigin({
      alertPoint,
      candidates: [
        candidate({ stockPointId: 'sp-1', available: 10, minStock: 10 }),
        candidate({ stockPointId: 'sp-b', businessUnitId: 'bu-b', businessUnitName: 'UN B', available: 30, minStock: 5 }),
      ],
      preferredSupplier: null,
    });
    expect(origin).toMatchObject({ kind: 'POINT', id: 'sp-b', businessUnitName: 'UN B', surplus: 25, sameBusinessUnit: false });
  });

  it('ignora o próprio ponto, pontos inativos e pontos que não enviam remessas', () => {
    const origin = chooseSuggestedOrigin({
      alertPoint,
      candidates: [
        candidate({ stockPointId: 'sp-alert', available: 999 }),
        candidate({ stockPointId: 'sp-1', available: 999, active: false }),
        candidate({ stockPointId: 'sp-2', available: 999, canSendTransfers: false }),
      ],
      preferredSupplier: { id: 'sup', name: 'Fornecedor Preferencial' },
    });
    expect(origin).toMatchObject({ kind: 'SUPPLIER', id: 'sup', name: 'Fornecedor Preferencial' });
  });

  it('sem pontos nem fornecedor preferencial → NONE', () => {
    expect(chooseSuggestedOrigin({ alertPoint, candidates: [], preferredSupplier: null }).kind).toBe('NONE');
  });
});
