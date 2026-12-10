import { AuthContext, Permission, Role } from '@/shared/domain/auth-context';
import {
  auditActionLabel,
  auditCategoryOf,
  defaultAuditResult,
  defaultAuditSeverity,
} from '@/shared/infrastructure/audit/audit-catalog';
import { assertCanVerifyAuditChain, resolveAuditScope } from './audit-scope';
import { nextIsoDay, zonedDayStart } from './audit-time';

const actor = (role: Role, businessUnitId: string | null = 'bu-a', permissions: Permission[] = []): AuthContext => ({
  userId: 'u1',
  email: 'x@y.z',
  name: 'X',
  role,
  organizationId: role === 'PLATFORM_ADMIN' ? null : 'org-1',
  businessUnitId,
  permissions,
  allStockPoints: true,
  stockPointIds: [],
});

describe('Auditoria — visibilidade', () => {
  it('Super Admin vê a Organização (ou uma UN escolhida)', () => {
    expect(resolveAuditScope(actor('SUPER_ADMIN', null))).toEqual({ kind: 'ORGANIZATION', organizationId: 'org-1' });
    expect(resolveAuditScope(actor('SUPER_ADMIN', null), { businessUnitId: 'bu-b' })).toEqual({ kind: 'BUSINESS_UNIT', organizationId: 'org-1', businessUnitId: 'bu-b' });
  });

  it('Consulta com "Ver todas as UN" vê a Organização; sem essa permissão, só a sua UN', () => {
    expect(resolveAuditScope(actor('VIEWER', 'bu-a', ['VIEW_ALL_BUSINESS_UNITS']))).toEqual({ kind: 'ORGANIZATION', organizationId: 'org-1' });
    expect(resolveAuditScope(actor('VIEWER'))).toEqual({ kind: 'BUSINESS_UNIT', organizationId: 'org-1', businessUnitId: 'bu-a' });
  });

  it('Admin de UN só vê a sua UN', () => {
    expect(resolveAuditScope(actor('BU_ADMIN'))).toEqual({ kind: 'BUSINESS_UNIT', organizationId: 'org-1', businessUnitId: 'bu-a' });
    expect(() => resolveAuditScope(actor('BU_ADMIN'), { businessUnitId: 'bu-b' })).toThrow();
  });

  it('nunca outra Organização', () => {
    expect(() => resolveAuditScope(actor('SUPER_ADMIN', null), { organizationId: 'org-2' })).toThrow();
  });

  it('Gestor de Stock e Operador não têm acesso', () => {
    expect(() => resolveAuditScope(actor('STOCK_MANAGER'))).toThrow();
    expect(() => resolveAuditScope(actor('WAREHOUSE_OPERATOR'))).toThrow();
  });

  it('Administrador da Plataforma: âmbito da plataforma, opcionalmente uma Organização ou só eventos sem Organização', () => {
    expect(resolveAuditScope(actor('PLATFORM_ADMIN', null))).toEqual({ kind: 'PLATFORM' });
    expect(resolveAuditScope(actor('PLATFORM_ADMIN', null), { organizationId: 'org-2' })).toEqual({ kind: 'PLATFORM', organizationId: 'org-2' });
    expect(resolveAuditScope(actor('PLATFORM_ADMIN', null), { organizationId: null })).toEqual({ kind: 'PLATFORM', organizationId: null });
  });

  it('verificar a integridade: Super Admin e Administrador da Plataforma', () => {
    expect(() => assertCanVerifyAuditChain(actor('SUPER_ADMIN', null))).not.toThrow();
    expect(() => assertCanVerifyAuditChain(actor('PLATFORM_ADMIN', null))).not.toThrow();
    expect(() => assertCanVerifyAuditChain(actor('BU_ADMIN'))).toThrow();
    expect(() => assertCanVerifyAuditChain(actor('VIEWER', 'bu-a', ['VIEW_ALL_BUSINESS_UNITS']))).toThrow();
  });
});

describe('Auditoria — catálogo', () => {
  it('criticidade e resultado por omissão', () => {
    expect([defaultAuditSeverity('LOGIN_FAILED'), defaultAuditResult('LOGIN_FAILED')]).toEqual(['MEDIUM', 'FAILED']);
    expect(defaultAuditSeverity('ACCOUNT_LOCKED')).toBe('HIGH');
    expect([defaultAuditSeverity('PASSWORD_RESET_TOKEN_REUSED'), defaultAuditResult('PASSWORD_RESET_TOKEN_REUSED')]).toEqual(['HIGH', 'FAILED']);
    expect(defaultAuditSeverity('AUDIT_CHAIN_BROKEN')).toBe('CRITICAL');
    expect([defaultAuditSeverity('LOGIN_SUCCEEDED'), defaultAuditResult('LOGIN_SUCCEEDED')]).toEqual(['LOW', 'SUCCESS']);
    // ações desconhecidas: pelo sufixo
    expect(defaultAuditSeverity('WIDGET_DELETED')).toBe('MEDIUM');
    expect(defaultAuditResult('WIDGET_SYNC_FAILED')).toBe('FAILED');
    expect(defaultAuditSeverity('WIDGET_CREATED')).toBe('LOW');
  });

  it('categoria pela ação ou pelo tipo de entidade', () => {
    expect(auditCategoryOf('LOGIN_FAILED', 'User')).toBe('AUTH');
    expect(auditCategoryOf('USER_CREATED', 'User')).toBe('ADMINISTRATION');
    expect(auditCategoryOf('TRANSFER_SOMETHING_NEW', 'Transfer')).toBe('DOCUMENTS');
    expect(auditCategoryOf('X', 'Unknown')).toBe('OTHER');
  });

  it('nomes em português, com recurso para ações desconhecidas', () => {
    expect(auditActionLabel('TRANSFER_SHIPPED')).toBe('Remessa expedida');
    expect(auditActionLabel('TRANSFER_ARCHIVED')).toBe('Remessa: archived');
    expect(auditActionLabel('PRODUCT_DELETED')).toBe('Produto: eliminação');
    expect(auditActionLabel('SOMETHING_ODD')).toBe('Something odd');
  });
});

describe('Auditoria — período no fuso da aplicação', () => {
  it('meia-noite de Luanda (UTC+1) é 23:00 UTC do dia anterior', () => {
    expect(zonedDayStart('2026-12-10', 'Africa/Luanda').toISOString()).toBe('2026-12-09T23:00:00.000Z');
    expect(zonedDayStart('2026-07-01', 'Europe/Lisbon').toISOString()).toBe('2026-06-30T23:00:00.000Z');
    expect(nextIsoDay('2026-12-31')).toBe('2027-01-01');
  });
});
