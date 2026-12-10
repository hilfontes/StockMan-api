import { AuthContext, Permission } from './auth-context';
import { AccessDeniedError } from './errors/domain.error';

/**
 * Regras de acesso puras (sem base de dados). Ver matriz de permissões em
 * spec/01-gestao-stock/00-visao-geral.md, ponto 3.
 */
export const AccessPolicy = {
  /** Devolve a Organização do utilizador; o Administrador da Plataforma não tem acesso a dados operacionais. */
  organizationOf(actor: AuthContext): string {
    if (!actor.organizationId) {
      throw new AccessDeniedError('O Administrador da Plataforma não tem acesso a dados das Organizações');
    }
    return actor.organizationId;
  },

  isPlatformAdmin(actor: AuthContext): boolean {
    return actor.role === 'PLATFORM_ADMIN';
  },

  isSuperAdmin(actor: AuthContext): boolean {
    return actor.role === 'SUPER_ADMIN';
  },

  hasPermission(actor: AuthContext, permission: Permission): boolean {
    return actor.permissions.includes(permission);
  },

  /** Vê todas as UN da Organização (Super Admin ou Consulta com "Ver todas as UN"). */
  seesAllBusinessUnits(actor: AuthContext): boolean {
    return (
      actor.role === 'SUPER_ADMIN' ||
      (actor.role === 'VIEWER' && actor.permissions.includes('VIEW_ALL_BUSINESS_UNITS'))
    );
  },

  canAccessBusinessUnit(actor: AuthContext, businessUnitId: string): boolean {
    return AccessPolicy.seesAllBusinessUnits(actor) || actor.businessUnitId === businessUnitId;
  },

  /** Gerir dados de uma UN (pontos, utilizadores): Super Admin ou Admin da própria UN. */
  assertCanManageBusinessUnit(actor: AuthContext, businessUnitId: string): void {
    const ok =
      actor.role === 'SUPER_ADMIN' ||
      (actor.role === 'BU_ADMIN' && actor.businessUnitId === businessUnitId);
    if (!ok) throw new AccessDeniedError('Não pode gerir esta Unidade de Negócio');
  },

  assertSuperAdmin(actor: AuthContext): void {
    if (actor.role !== 'SUPER_ADMIN') {
      throw new AccessDeniedError('Operação reservada ao Super Admin de UN');
    }
  },

  assertPlatformAdmin(actor: AuthContext): void {
    if (actor.role !== 'PLATFORM_ADMIN') {
      throw new AccessDeniedError('Operação reservada ao Administrador da Plataforma');
    }
  },

  /** Catálogo da Organização: Super Admin ou permissão "Gerir Catálogo". */
  assertCanManageCatalog(actor: AuthContext): void {
    if (actor.role !== 'SUPER_ADMIN' && !actor.permissions.includes('MANAGE_CATALOG')) {
      throw new AccessDeniedError('Não tem permissão para gerir o catálogo');
    }
  },

  /** Definir mínimos/máximos e outras operações de gestão de stock. */
  assertCanManageStock(actor: AuthContext): void {
    if (!['SUPER_ADMIN', 'BU_ADMIN', 'STOCK_MANAGER'].includes(actor.role)) {
      throw new AccessDeniedError('Não tem permissão para gerir parâmetros de stock');
    }
  },
};
