import { Permission, Role } from '@/shared/domain/auth-context';
import { InvalidDataError } from '@/shared/domain/errors/domain.error';
import {
  CannotDeactivateSelfError,
  InvalidActivationTokenError,
  InvalidUserScopeError,
} from './user.errors';

export type UserStatus = 'PENDING_ACTIVATION' | 'ACTIVE' | 'INACTIVE';
export type ThemePreference = 'system' | 'light' | 'dark';

export interface UserProps {
  id: string;
  organizationId: string | null;
  businessUnitId: string | null;
  name: string;
  email: string;
  phone: string | null;
  passwordHash: string | null;
  role: Role;
  status: UserStatus;
  allStockPoints: boolean;
  stockPointIds: string[];
  permissions: Permission[];
  locale: string;
  theme: ThemePreference;
  activationTokenHash: string | null;
  activationTokenExpires: Date | null;
  lastLoginAt: Date | null;
  /** UC-A03 1.5 — utilizador em campo: timeout de inatividade alargado */
  extendedSessionTimeout: boolean;
  /** Só leitura aqui (gerido pelo módulo auth — UC-A04 / UC-A01) */
  lockedAt: Date | null;
  lockedReason: string | null;
  twoFactorEnabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateUserProps {
  organizationId: string | null;
  businessUnitId: string | null;
  name: string;
  email: string;
  phone?: string | null;
  role: Role;
  allStockPoints?: boolean;
  stockPointIds?: string[];
  permissions?: Permission[];
  locale?: string;
  theme?: ThemePreference;
  extendedSessionTimeout?: boolean;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ACTIVATION_TTL_MS = 72 * 60 * 60 * 1000;

export function normalizeEmail(email: string): string {
  const value = email.trim().toLowerCase();
  if (!EMAIL_RE.test(value)) throw new InvalidDataError(`Email inválido: "${email}"`, 'INVALID_EMAIL');
  return value;
}

export class User {
  private constructor(private props: UserProps) {}

  static create(input: CreateUserProps, id: string): User {
    const now = new Date();
    const user = new User({
      id,
      organizationId: input.organizationId,
      businessUnitId: input.businessUnitId,
      name: User.validName(input.name),
      email: normalizeEmail(input.email),
      phone: input.phone?.trim() || null,
      passwordHash: null,
      role: input.role,
      status: 'PENDING_ACTIVATION',
      allStockPoints: input.allStockPoints ?? true,
      stockPointIds: input.stockPointIds ?? [],
      permissions: input.permissions ?? [],
      locale: input.locale ?? 'pt',
      theme: input.theme ?? 'system',
      activationTokenHash: null,
      activationTokenExpires: null,
      lastLoginAt: null,
      extendedSessionTimeout: input.extendedSessionTimeout ?? false,
      lockedAt: null,
      lockedReason: null,
      twoFactorEnabled: false,
      createdAt: now,
      updatedAt: now,
    });
    user.assertScope();
    return user;
  }

  static restore(props: UserProps): User {
    return new User({ ...props });
  }

  // ── Regras de âmbito (00-visao-geral, pontos 2 e 3) ─────────────────────────
  private assertScope(): void {
    const p = this.props;
    if (p.role === 'PLATFORM_ADMIN') {
      if (p.organizationId || p.businessUnitId) {
        throw new InvalidUserScopeError('O Administrador da Plataforma não pertence a nenhuma Organização');
      }
      return;
    }
    if (!p.organizationId) throw new InvalidUserScopeError('O utilizador tem de pertencer a uma Organização');
    if (p.role === 'SUPER_ADMIN') {
      p.businessUnitId = null;
      p.allStockPoints = true;
      p.stockPointIds = [];
    } else if (!p.businessUnitId) {
      throw new InvalidUserScopeError('O utilizador tem de pertencer a uma Unidade de Negócio');
    }
    if (!p.allStockPoints && p.stockPointIds.length === 0) {
      throw new InvalidUserScopeError('Selecione pelo menos um Ponto de Stock ou "Todos os pontos da UN"');
    }
    if (p.allStockPoints) p.stockPointIds = [];
    if (p.permissions.includes('VIEW_ALL_BUSINESS_UNITS') && p.role !== 'VIEWER') {
      throw new InvalidUserScopeError('"Ver todas as UN" aplica-se apenas ao perfil Consulta');
    }
    if (p.permissions.includes('SELL') && p.role === 'VIEWER') {
      throw new InvalidUserScopeError('"Vender" não se aplica ao perfil Consulta');
    }
  }

  private static validName(name: string): string {
    const value = name?.trim() ?? '';
    if (value.length < 2) throw new InvalidDataError('O nome deve ter pelo menos 2 caracteres', 'INVALID_NAME');
    return value;
  }

  // ── Comportamento ───────────────────────────────────────────────────────────
  update(changes: {
    name?: string;
    phone?: string | null;
    role?: Role;
    businessUnitId?: string | null;
    allStockPoints?: boolean;
    stockPointIds?: string[];
    permissions?: Permission[];
    extendedSessionTimeout?: boolean;
  }): void {
    if (changes.name !== undefined) this.props.name = User.validName(changes.name);
    if (changes.phone !== undefined) this.props.phone = changes.phone?.trim() || null;
    if (changes.role !== undefined) this.props.role = changes.role;
    if (changes.businessUnitId !== undefined) this.props.businessUnitId = changes.businessUnitId;
    if (changes.allStockPoints !== undefined) this.props.allStockPoints = changes.allStockPoints;
    if (changes.stockPointIds !== undefined) this.props.stockPointIds = changes.stockPointIds;
    if (changes.permissions !== undefined) this.props.permissions = changes.permissions;
    if (changes.extendedSessionTimeout !== undefined) this.props.extendedSessionTimeout = changes.extendedSessionTimeout;
    this.assertScope();
    this.touch();
  }

  updatePreferences(changes: { locale?: string; theme?: ThemePreference }): void {
    if (changes.locale) this.props.locale = changes.locale;
    if (changes.theme) this.props.theme = changes.theme;
    this.touch();
  }

  issueActivationToken(tokenHash: string, now = new Date()): void {
    this.props.activationTokenHash = tokenHash;
    this.props.activationTokenExpires = new Date(now.getTime() + ACTIVATION_TTL_MS);
    this.touch();
  }

  activate(passwordHash: string, now = new Date()): void {
    if (!this.props.activationTokenExpires || this.props.activationTokenExpires < now) {
      throw new InvalidActivationTokenError();
    }
    this.props.passwordHash = passwordHash;
    this.props.status = 'ACTIVE';
    this.props.activationTokenHash = null;
    this.props.activationTokenExpires = null;
    this.touch();
  }

  deactivate(byUserId: string): void {
    if (byUserId === this.props.id) throw new CannotDeactivateSelfError();
    this.props.status = 'INACTIVE';
    this.touch();
  }

  reactivate(): void {
    this.props.status = this.props.passwordHash ? 'ACTIVE' : 'PENDING_ACTIVATION';
    this.touch();
  }

  recordLogin(now = new Date()): void {
    this.props.lastLoginAt = now;
  }

  private touch(): void {
    this.props.updatedAt = new Date();
  }

  // ── Leitura ─────────────────────────────────────────────────────────────────
  get id() { return this.props.id; }
  get organizationId() { return this.props.organizationId; }
  get businessUnitId() { return this.props.businessUnitId; }
  get name() { return this.props.name; }
  get email() { return this.props.email; }
  get phone() { return this.props.phone; }
  get passwordHash() { return this.props.passwordHash; }
  get role() { return this.props.role; }
  get status() { return this.props.status; }
  get allStockPoints() { return this.props.allStockPoints; }
  get stockPointIds() { return [...this.props.stockPointIds]; }
  get permissions() { return [...this.props.permissions]; }
  get locale() { return this.props.locale; }
  get theme() { return this.props.theme; }
  get activationTokenHash() { return this.props.activationTokenHash; }
  get activationTokenExpires() { return this.props.activationTokenExpires; }
  get lastLoginAt() { return this.props.lastLoginAt; }
  get extendedSessionTimeout() { return this.props.extendedSessionTimeout; }
  get lockedAt() { return this.props.lockedAt; }
  get lockedReason() { return this.props.lockedReason; }
  get twoFactorEnabled() { return this.props.twoFactorEnabled; }
  get createdAt() { return this.props.createdAt; }
  get updatedAt() { return this.props.updatedAt; }
  get isActive() { return this.props.status === 'ACTIVE'; }

  snapshot(): Omit<UserProps, 'passwordHash' | 'activationTokenHash'> {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { passwordHash, activationTokenHash, ...safe } = this.props;
    return { ...safe };
  }
}
