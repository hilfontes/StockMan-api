import { RECIPIENT_ROLES } from '@/shared/application/ports/notifier.port';
import { Role } from '@/shared/domain/auth-context';
import { CandidateUser, canAccessPoint, preferenceMap, resolveRecipients, wantsEmail } from './recipient-rules';

const user = (id: string, role: Role, businessUnitId: string | null, extra: Partial<CandidateUser> = {}): CandidateUser => ({
  id,
  role,
  businessUnitId,
  allStockPoints: true,
  stockPointIds: [],
  permissions: [],
  ...extra,
});

// UN A: pontos p1, p2; UN B: ponto p3
const pointUnits = new Map([
  ['p1', 'bu-a'],
  ['p2', 'bu-a'],
  ['p3', 'bu-b'],
]);

const users: CandidateUser[] = [
  user('super', 'SUPER_ADMIN', null),
  user('admin-a', 'BU_ADMIN', 'bu-a'),
  user('admin-b', 'BU_ADMIN', 'bu-b'),
  user('gestor-a', 'STOCK_MANAGER', 'bu-a'),
  user('gestor-p2', 'STOCK_MANAGER', 'bu-a', { allStockPoints: false, stockPointIds: ['p2'] }),
  user('gestor-b', 'STOCK_MANAGER', 'bu-b'),
  user('operador-a', 'WAREHOUSE_OPERATOR', 'bu-a'),
  user('consulta-a', 'VIEWER', 'bu-a'),
  user('consulta-all', 'VIEWER', 'bu-a', { permissions: ['VIEW_ALL_BUSINESS_UNITS'] }),
  user('aprovador-a', 'WAREHOUSE_OPERATOR', 'bu-a', { permissions: ['APPROVE_ADJUSTMENTS'] }),
];

const sorted = (ids: string[]) => [...ids].sort();

describe('Notificações — acesso a pontos', () => {
  it('Super Admin vê todos os pontos; restantes perfis só os da sua UN (todos ou atribuídos)', () => {
    expect(canAccessPoint(users[0]!, 'p3', 'bu-b')).toBe(true);
    expect(canAccessPoint(user('x', 'STOCK_MANAGER', 'bu-a'), 'p3', 'bu-b')).toBe(false);
    expect(canAccessPoint(user('x', 'STOCK_MANAGER', 'bu-a', { allStockPoints: false, stockPointIds: ['p2'] }), 'p1', 'bu-a')).toBe(false);
    expect(canAccessPoint(user('x', 'STOCK_MANAGER', 'bu-a', { allStockPoints: false, stockPointIds: ['p2'] }), 'p2', 'bu-a')).toBe(true);
    expect(canAccessPoint(user('x', 'PLATFORM_ADMIN', null), 'p1', 'bu-a')).toBe(false);
  });
});

describe('Notificações — resolução de destinatários', () => {
  it('aprovadores de remessa da origem (UC-T03): gestores com acesso ao ponto, incluindo Super Admin', () => {
    const ids = resolveRecipients({ stockPoints: { ids: ['p1'], roles: RECIPIENT_ROLES.APPROVERS } }, users, pointUnits);
    expect(sorted(ids)).toEqual(['admin-a', 'gestor-a', 'super']);
  });

  it('remessa entre UN: origem e destino, sem duplicados', () => {
    const ids = resolveRecipients({ stockPoints: { ids: ['p1', 'p3'], roles: RECIPIENT_ROLES.APPROVERS } }, users, pointUnits);
    expect(sorted(ids)).toEqual(['admin-a', 'admin-b', 'gestor-a', 'gestor-b', 'super']);
  });

  it('gestores e operadores do ponto de destino (expedição) — consulta nunca recebe', () => {
    const ids = resolveRecipients({ stockPoints: { ids: ['p2'], roles: RECIPIENT_ROLES.OPERATORS } }, users, pointUnits);
    expect(sorted(ids)).toEqual(['admin-a', 'aprovador-a', 'gestor-a', 'gestor-p2', 'operador-a']);
  });

  it('aprovadores de ajustes (UC-S09): Admin da UN, Super Admin ou permissão "Aprovar Ajustes" com acesso ao ponto', () => {
    const ids = resolveRecipients(
      { stockPoints: { ids: ['p1'], roles: ['SUPER_ADMIN', 'BU_ADMIN'], permissions: ['APPROVE_ADJUSTMENTS'] } },
      users,
      pointUnits,
    );
    expect(sorted(ids)).toEqual(['admin-a', 'aprovador-a', 'super']);
  });

  it('Admin da UN e Super Admins (inventário / devoluções acima do limite)', () => {
    expect(sorted(resolveRecipients({ businessUnitAdmins: ['bu-b'], superAdmins: true }, users, pointUnits))).toEqual(['admin-b', 'super']);
  });

  it('o autor do evento nunca é notificado e utilizadores desconhecidos/inativos são ignorados', () => {
    const ids = resolveRecipients({ userIds: ['gestor-a', 'inativo', null, undefined], stockPoints: { ids: ['p1'], roles: ['STOCK_MANAGER'] } }, users, pointUnits, 'gestor-a');
    expect(ids).toEqual([]);
    expect(resolveRecipients({ userIds: ['gestor-b', 'gestor-b'] }, users, pointUnits, 'super')).toEqual(['gestor-b']);
  });

  it('pontos de outra Organização (sem UN conhecida) não dão destinatários', () => {
    expect(resolveRecipients({ stockPoints: { ids: ['p-outra-org'], roles: RECIPIENT_ROLES.APPROVERS } }, users, pointUnits)).toEqual([]);
  });
});

describe('Notificações — preferências de email', () => {
  it('interruptor geral desliga todos os emails; por tipo, ausente = ativo', () => {
    expect(wantsEmail({ emailNotifications: true, emailPreferences: null }, 'TRANSFER_SUBMITTED')).toBe(true);
    expect(wantsEmail({ emailNotifications: false, emailPreferences: null }, 'TRANSFER_SUBMITTED')).toBe(false);
    expect(wantsEmail({ emailNotifications: true, emailPreferences: { TRANSFER_SUBMITTED: false } }, 'TRANSFER_SUBMITTED')).toBe(false);
    expect(wantsEmail({ emailNotifications: true, emailPreferences: { TRANSFER_SUBMITTED: false } }, 'STOCK_OUT')).toBe(true);
  });

  it('o evento pode pedir só notificação no sistema', () => {
    expect(wantsEmail({ emailNotifications: true, emailPreferences: {} }, 'STOCK_OUT', false)).toBe(false);
  });

  it('mapa de preferências ignora valores inválidos', () => {
    expect(preferenceMap({ A: false, B: 'x', C: true })).toEqual({ A: false, C: true });
    expect(preferenceMap([1, 2])).toEqual({});
    expect(preferenceMap('x')).toEqual({});
  });
});
