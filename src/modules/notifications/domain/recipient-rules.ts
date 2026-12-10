import { NotificationType, RecipientSpec } from '@/shared/application/ports/notifier.port';
import { Role } from '@/shared/domain/auth-context';

/** Utilizador candidato a destinatário (ativo, da Organização). */
export interface CandidateUser {
  id: string;
  role: Role;
  businessUnitId: string | null;
  allStockPoints: boolean;
  stockPointIds: readonly string[];
  permissions: readonly string[];
}

/**
 * Acesso a um ponto — a mesma regra do âmbito dos pedidos (PrismaStockPointScopeAdapter):
 * Super Admin vê todos os pontos da Organização; os restantes perfis veem os pontos da sua UN
 * (todos, ou só os atribuídos).
 */
export function canAccessPoint(user: CandidateUser, pointId: string, pointBusinessUnitId: string): boolean {
  if (user.role === 'SUPER_ADMIN') return true;
  if (user.role === 'PLATFORM_ADMIN') return false;
  if (user.role === 'VIEWER' && user.permissions.includes('VIEW_ALL_BUSINESS_UNITS')) return true;
  if (user.businessUnitId !== pointBusinessUnitId) return false;
  return user.allStockPoints || user.stockPointIds.includes(pointId);
}

/**
 * Resolve os destinatários de uma notificação (união dos critérios, sem duplicados, sem o autor).
 * `pointUnits` dá a UN de cada ponto referido em `spec.stockPoints`.
 */
export function resolveRecipients(
  spec: RecipientSpec,
  users: readonly CandidateUser[],
  pointUnits: ReadonlyMap<string, string>,
  actorId?: string | null,
): string[] {
  const result = new Set<string>();
  const known = new Set(users.map((u) => u.id));

  for (const id of spec.userIds ?? []) if (id && known.has(id)) result.add(id);

  if (spec.stockPoints?.ids.length) {
    const { ids, roles, permissions = [] } = spec.stockPoints;
    for (const u of users) {
      const eligible = roles.includes(u.role) || permissions.some((p) => u.permissions.includes(p));
      if (!eligible || u.role === 'VIEWER') continue;
      if (ids.some((pid) => pointUnits.has(pid) && canAccessPoint(u, pid, pointUnits.get(pid)!))) result.add(u.id);
    }
  }

  if (spec.businessUnitAdmins?.length) {
    for (const u of users) {
      if (u.role === 'BU_ADMIN' && u.businessUnitId && spec.businessUnitAdmins.includes(u.businessUnitId)) result.add(u.id);
    }
  }

  if (spec.superAdmins) for (const u of users) if (u.role === 'SUPER_ADMIN') result.add(u.id);

  if (actorId) result.delete(actorId);
  return [...result];
}

/** Preferências de email do utilizador: interruptor geral + mapa tipo → boolean (ausente = ativo). */
export interface EmailPreferenceState {
  emailNotifications: boolean;
  emailPreferences: unknown;
}

export function preferenceMap(raw: unknown): Record<string, boolean> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const map: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (typeof v === 'boolean') map[k] = v;
  return map;
}

/** Recebe email deste tipo? (o pedido pode desligar o email — `requested === false`). */
export function wantsEmail(user: EmailPreferenceState, type: NotificationType, requested?: boolean): boolean {
  if (requested === false || !user.emailNotifications) return false;
  return preferenceMap(user.emailPreferences)[type] !== false;
}
