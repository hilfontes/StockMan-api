import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { AccessDeniedError } from '@/shared/domain/errors/domain.error';
import type { AuditCategory } from '@/shared/infrastructure/audit/audit-catalog';

/**
 * Quem vê que eventos da trilha de auditoria (UC-A05 RNF 4.1, 00-visao-geral ponto 3).
 *
 * - Super Admin de UN e Consulta/Auditor com "Ver todas as UN": toda a sua Organização
 *   (podem restringir a uma UN com o filtro businessUnitId).
 * - Admin de UN e Consulta/Auditor da UN: eventos da sua UN, isto é, eventos feitos por
 *   utilizadores da UN e eventos sobre entidades da UN (a própria UN, os seus pontos de stock
 *   e utilizadores, e documentos em que um dos pontos é da UN: remessas, requisições,
 *   receções, devoluções, inventários, ajustes, lotes). Não vê eventos de catálogo/organização
 *   feitos por utilizadores de outras UN ou pelo Super Admin.
 * - Administrador da Plataforma: eventos da plataforma (sem Organização) e, das Organizações,
 *   apenas os de autenticação, conta, segurança, plataforma e auditoria — nunca documentos,
 *   stock, catálogo ou relatórios (UC-S15 "Admin da Plataforma sem dados").
 * - Gestor de Stock e Operador: sem acesso.
 */
export type AuditScope =
  /** organizationId: undefined = todas; null = só eventos da plataforma (sem Organização) */
  | { kind: 'PLATFORM'; organizationId?: string | null }
  | { kind: 'ORGANIZATION'; organizationId: string }
  | { kind: 'BUSINESS_UNIT'; organizationId: string; businessUnitId: string };

/** Categorias das Organizações visíveis para o Administrador da Plataforma. */
export const PLATFORM_VISIBLE_CATEGORIES: readonly AuditCategory[] = ['AUTH', 'ACCOUNT', 'SECURITY', 'PLATFORM', 'AUDIT'];

export function canReadAudit(actor: AuthContext): boolean {
  return ['PLATFORM_ADMIN', 'SUPER_ADMIN', 'BU_ADMIN', 'VIEWER'].includes(actor.role);
}

export function resolveAuditScope(actor: AuthContext, requested: { organizationId?: string | null; businessUnitId?: string } = {}): AuditScope {
  if (!canReadAudit(actor)) throw new AccessDeniedError('Não tem permissão para consultar a auditoria');

  if (AccessPolicy.isPlatformAdmin(actor)) {
    return requested.organizationId !== undefined ? { kind: 'PLATFORM', organizationId: requested.organizationId } : { kind: 'PLATFORM' };
  }

  const organizationId = AccessPolicy.organizationOf(actor);
  if (requested.organizationId !== undefined && requested.organizationId !== organizationId) {
    throw new AccessDeniedError('Não tem acesso à auditoria de outra Organização');
  }

  if (AccessPolicy.seesAllBusinessUnits(actor)) {
    return requested.businessUnitId
      ? { kind: 'BUSINESS_UNIT', organizationId, businessUnitId: requested.businessUnitId }
      : { kind: 'ORGANIZATION', organizationId };
  }

  if (!actor.businessUnitId) throw new AccessDeniedError('Não tem permissão para consultar a auditoria');
  if (requested.businessUnitId && requested.businessUnitId !== actor.businessUnitId) {
    throw new AccessDeniedError('Não tem acesso à auditoria desta Unidade de Negócio');
  }
  return { kind: 'BUSINESS_UNIT', organizationId, businessUnitId: actor.businessUnitId };
}

/** Verificar a integridade da cadeia: Super Admin de UN e Administrador da Plataforma. */
export function assertCanVerifyAuditChain(actor: AuthContext): void {
  if (actor.role !== 'SUPER_ADMIN' && actor.role !== 'PLATFORM_ADMIN') {
    throw new AccessDeniedError('A verificação de integridade está reservada ao Super Admin de UN');
  }
}
