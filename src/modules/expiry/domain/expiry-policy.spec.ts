import { AuthContext, Role } from '@/shared/domain/auth-context';
import { canManageLots, classifyExpiry, expiryWindow, inWindow } from './expiry-policy';

const actor = (role: Role): AuthContext => ({
  userId: 'u',
  email: 'x@y.z',
  name: 'X',
  role,
  organizationId: 'org',
  businessUnitId: 'bu',
  permissions: [],
  allStockPoints: true,
  stockPointIds: [],
});

describe('Validades (UC-S11) — regras', () => {
  it('classificação: expirado, a expirar (inclusive no limite) e ok', () => {
    expect(classifyExpiry(-1, 7)).toBe('EXPIRED');
    expect(classifyExpiry(0, 7)).toBe('EXPIRING');
    expect(classifyExpiry(7, 7)).toBe('EXPIRING');
    expect(classifyExpiry(8, 7)).toBe('OK');
    expect(classifyExpiry(0, 0)).toBe('EXPIRING');
  });

  it('janelas dos filtros: expirados, a expirar (dias pedidos ou do produto) e todos', () => {
    expect(expiryWindow('EXPIRED')).toEqual({ max: -1 });
    expect(expiryWindow('EXPIRING', 30)).toEqual({ min: 0, max: 30 });
    expect(expiryWindow('EXPIRING')).toEqual({ min: 0, max: 'PRODUCT' });
    expect(expiryWindow('ALL')).toEqual({});

    expect(inWindow(-3, 7, expiryWindow('EXPIRED'))).toBe(true);
    expect(inWindow(0, 7, expiryWindow('EXPIRED'))).toBe(false);
    expect(inWindow(-1, 7, expiryWindow('EXPIRING', 7))).toBe(false);
    expect(inWindow(7, 7, expiryWindow('EXPIRING', 7))).toBe(true);
    expect(inWindow(8, 7, expiryWindow('EXPIRING', 7))).toBe(false);
    // por omissão, os dias de alerta de cada produto
    expect(inWindow(10, 14, expiryWindow('EXPIRING'))).toBe(true);
    expect(inWindow(10, 7, expiryWindow('EXPIRING'))).toBe(false);
    expect(inWindow(400, 7, expiryWindow('ALL'))).toBe(true);
  });

  it('marcar promoção: só gestores', () => {
    expect(canManageLots(actor('STOCK_MANAGER'))).toBe(true);
    expect(canManageLots(actor('BU_ADMIN'))).toBe(true);
    expect(canManageLots(actor('WAREHOUSE_OPERATOR'))).toBe(false);
    expect(canManageLots(actor('VIEWER'))).toBe(false);
  });
});
