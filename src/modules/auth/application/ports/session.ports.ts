import { AuthContext } from '@/shared/domain/auth-context';

export const SESSION_READER = Symbol('ISessionReader');
export const ACCESS_TOKEN_ISSUER = Symbol('IAccessTokenIssuer');

export const TOTP_PROVIDER = Symbol('ITotpProvider');

export interface AccessTokenPayload {
  sub: string;
  org: string | null;
  role: string;
  /** Sessão no servidor (UserSession.id) — obrigatória (UC-A01 4.3, UC-A03) */
  sid: string;
  /** Presente apenas nos tokens intermédios do 2FA (nunca aceites como sessão) */
  purpose?: string;
}

export interface IAccessTokenIssuer {
  issue(payload: AccessTokenPayload): Promise<{ accessToken: string; expiresIn: string; expiresAt: Date }>;
  /** Token curto (5 min) entre a password e o código 2FA. */
  issueMfaChallenge(userId: string): Promise<{ challengeToken: string; expiresInSeconds: number }>;
  /** userId do desafio, ou null se inválido/expirado. */
  verifyMfaChallenge(token: string): Promise<string | null>;
}

/** Códigos TOTP (RFC 6238) da aplicação autenticadora. */
export interface ITotpProvider {
  generateSecret(): string;
  otpauthUrl(accountName: string, secret: string): string;
  /** Aceita o passo atual e ±1 (30 s) para tolerar diferenças de relógio. */
  verify(code: string, secret: string): boolean;
}

export interface SessionStockPoint {
  id: string;
  code: string;
  name: string;
  type: string;
}

export interface SessionBusinessUnit {
  id: string;
  code: string;
  name: string;
  stockPoints: SessionStockPoint[];
}

export interface SessionContext {
  user: {
    id: string;
    name: string;
    email: string;
    role: string;
    permissions: string[];
    locale: string;
    theme: string;
  };
  organization: { id: string; code: string; name: string; hasLogo: boolean; currency: string } | null;
  /** UN e pontos acessíveis ao utilizador (seletor de contexto — 00-visao-geral 5.1.2) */
  businessUnits: SessionBusinessUnit[];
  /** UC-A03 — sessão atual e limites de inatividade (aviso no browser) */
  security: { sessionId: string | null; idleMinutes: number; warningMinutes: number };
}

export interface ISessionReader {
  /** Constrói o AuthContext de um utilizador ativo numa Organização ativa; null caso contrário. */
  loadAuthContext(userId: string): Promise<AuthContext | null>;
  isOrganizationActive(organizationId: string): Promise<boolean>;
  loadSessionContext(actor: AuthContext): Promise<SessionContext>;
}
