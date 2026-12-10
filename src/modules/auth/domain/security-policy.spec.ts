import { authenticator } from 'otplib';
import { AuthContext, Role } from '@/shared/domain/auth-context';
import { OtplibTotpProvider } from '../infrastructure/otplib-totp.provider';
import { passwordViolations } from './password-policy';
import {
  canAdministerUser,
  canRequestPasswordReset,
  checkResetToken,
  checkSession,
  detectTwoFactorMethod,
  idleMinutesFor,
  isTwoFactorLocked,
  isTwoFactorMandatory,
  isTwoFactorRequired,
  normalizeRecoveryCode,
  registerFailedLogin,
  registerTwoFactorFailure,
  shouldTouchActivity,
} from './security-policy';

const MIN = 60_000;
const at = (base: Date, minutes: number) => new Date(base.getTime() + minutes * MIN);
const NOW = new Date('2026-12-10T12:00:00Z');

describe('Política de passwords (UC-A02 2.1)', () => {
  it('exige 8+ caracteres, maiúscula, número e carácter especial', () => {
    expect(passwordViolations('Abcdef1!')).toEqual([]);
    expect(passwordViolations('Ab1!')).toEqual(['MIN_LENGTH']);
    expect(passwordViolations('abcdefg1!')).toEqual(['UPPERCASE']);
    expect(passwordViolations('Abcdefgh!')).toEqual(['DIGIT']);
    expect(passwordViolations('StockMan2026')).toEqual(['SPECIAL']);
    expect(passwordViolations('')).toEqual(['MIN_LENGTH', 'UPPERCASE', 'DIGIT', 'SPECIAL']);
  });
});

describe('Bloqueio por tentativas falhadas (UC-A04)', () => {
  const settings = { maxFailedLogins: 5, failedLoginResetMinutes: 30 };

  it('bloqueia à 5.ª falha consecutiva', () => {
    let state = { failedLoginCount: 0, lastFailedLoginAt: null as Date | null };
    const results: boolean[] = [];
    for (let i = 0; i < 5; i++) {
      const next = registerFailedLogin(state, settings, at(NOW, i));
      results.push(next.lock);
      state = next;
    }
    expect(results).toEqual([false, false, false, false, true]);
    expect(state.failedLoginCount).toBe(5);
  });

  it('o contador recomeça após 30 minutos sem tentativas', () => {
    const next = registerFailedLogin({ failedLoginCount: 4, lastFailedLoginAt: NOW }, settings, at(NOW, 31));
    expect(next).toMatchObject({ failedLoginCount: 1, lock: false });
    const within = registerFailedLogin({ failedLoginCount: 4, lastFailedLoginAt: NOW }, settings, at(NOW, 29));
    expect(within).toMatchObject({ failedLoginCount: 5, lock: true });
  });
});

describe('2FA (UC-A01)', () => {
  it('é exigido quando ativado pelo utilizador ou imposto pela Organização / plataforma', () => {
    const base = { role: 'STOCK_MANAGER' as Role, twoFactorEnabled: false, organizationRequiresTwoFactor: false, platformRequiresTwoFactor: true };
    expect(isTwoFactorRequired(base)).toBe(false);
    expect(isTwoFactorRequired({ ...base, twoFactorEnabled: true })).toBe(true);
    expect(isTwoFactorRequired({ ...base, organizationRequiresTwoFactor: true })).toBe(true);
    expect(isTwoFactorRequired({ ...base, role: 'PLATFORM_ADMIN' })).toBe(true);
    expect(isTwoFactorMandatory({ role: 'PLATFORM_ADMIN', organizationRequiresTwoFactor: true, platformRequiresTwoFactor: false })).toBe(false);
  });

  it('5 códigos errados bloqueiam o passo 2FA durante 30 minutos', () => {
    let count = 0;
    for (let i = 1; i <= 4; i++) {
      const r = registerTwoFactorFailure(count, NOW);
      expect(r.twoFactorLockedUntil).toBeNull();
      expect(r.attemptsRemaining).toBe(5 - i);
      count = r.twoFactorFailedCount;
    }
    const locked = registerTwoFactorFailure(count, NOW);
    expect(locked.twoFactorLockedUntil).toEqual(at(NOW, 30));
    expect(locked.twoFactorFailedCount).toBe(0);
    expect(isTwoFactorLocked(locked.twoFactorLockedUntil, at(NOW, 29))).toBe(true);
    expect(isTwoFactorLocked(locked.twoFactorLockedUntil, at(NOW, 30))).toBe(false);
  });

  it('distingue código TOTP de código de recuperação', () => {
    expect(detectTwoFactorMethod('123456')).toBe('TOTP');
    expect(detectTwoFactorMethod('123 456')).toBe('TOTP');
    expect(detectTwoFactorMethod('ABCD-2345')).toBe('RECOVERY_CODE');
    expect(detectTwoFactorMethod('2345-6789')).toBe('RECOVERY_CODE');
    expect(normalizeRecoveryCode('abcd-2345 ')).toBe('ABCD2345');
  });

  it('TOTP aceita o código atual e ±1 passo, rejeita códigos antigos', () => {
    const provider = new OtplibTotpProvider();
    const secret = provider.generateSecret();
    const gen = authenticator.clone();
    const now = Date.now();
    const codeAt = (offsetSteps: number) => gen.clone({ epoch: now + offsetSteps * 30_000 }).generate(secret);
    expect(provider.verify(codeAt(0), secret)).toBe(true);
    expect(provider.verify(codeAt(-1), secret)).toBe(true);
    expect(provider.verify(codeAt(1), secret)).toBe(true);
    const old = codeAt(-4);
    if (![codeAt(-1), codeAt(0), codeAt(1)].includes(old)) expect(provider.verify(old, secret)).toBe(false);
    expect(provider.verify('abc123', secret)).toBe(false);
    expect(provider.otpauthUrl('a@b.c', secret)).toMatch(/^otpauth:\/\/totp\/StockMan:a%40b\.c\?secret=/);
  });
});

describe('Sessões (UC-A03)', () => {
  const session = { endedAt: null, expiresAt: at(NOW, 480), lastActivityAt: NOW };

  it('ativa dentro do limite de inatividade + aviso', () => {
    expect(checkSession(session, 30, 5, at(NOW, 34))).toBe('ACTIVE');
    expect(checkSession(session, 30, 5, at(NOW, 36))).toBe('IDLE_TIMEOUT');
    expect(checkSession(session, 60, 5, at(NOW, 50))).toBe('ACTIVE');
  });

  it('expirada no fim do JWT e terminada quando endedAt existe', () => {
    expect(checkSession({ ...session, lastActivityAt: at(NOW, 479) }, 30, 5, at(NOW, 480))).toBe('EXPIRED');
    expect(checkSession({ ...session, endedAt: NOW }, 30, 5, NOW)).toBe('ENDED');
  });

  it('timeout alargado para utilizadores em campo', () => {
    const settings = { sessionIdleMinutes: 30, sessionIdleMinutesExtended: 60 };
    expect(idleMinutesFor(settings, false)).toBe(30);
    expect(idleMinutesFor(settings, true)).toBe(60);
  });

  it('a última atividade é gravada no máximo uma vez por minuto', () => {
    expect(shouldTouchActivity(NOW, new Date(NOW.getTime() + 30_000))).toBe(false);
    expect(shouldTouchActivity(NOW, new Date(NOW.getTime() + 60_000))).toBe(true);
  });
});

describe('Tokens de redefinição (UC-A02)', () => {
  it('válido 15 minutos e de uso único', () => {
    const token = { expiresAt: at(NOW, 15), usedAt: null };
    expect(checkResetToken(token, at(NOW, 14))).toBe('VALID');
    expect(checkResetToken(token, at(NOW, 15))).toBe('EXPIRED');
    expect(checkResetToken({ ...token, usedAt: at(NOW, 1) }, at(NOW, 2))).toBe('USED');
    expect(checkResetToken(null, NOW)).toBe('INVALID');
  });

  it('máximo de 3 pedidos por hora', () => {
    expect(canRequestPasswordReset(2)).toBe(true);
    expect(canRequestPasswordReset(3)).toBe(false);
  });
});

describe('Quem administra a segurança de quem', () => {
  const actor = (role: Role, organizationId: string | null = 'org', businessUnitId: string | null = 'bu-a'): AuthContext => ({
    userId: 'admin',
    email: 'a@b.c',
    name: 'A',
    role,
    organizationId,
    businessUnitId,
    permissions: [],
    allStockPoints: true,
    stockPointIds: [],
  });
  const target = (role: Role, organizationId: string | null = 'org', businessUnitId: string | null = 'bu-a') => ({ id: 't', role, organizationId, businessUnitId });

  it('Super Admin: toda a Organização; Admin da UN: só a sua UN e nunca Super Admins', () => {
    expect(canAdministerUser(actor('SUPER_ADMIN', 'org', null), target('SUPER_ADMIN', 'org', null))).toBe(true);
    expect(canAdministerUser(actor('SUPER_ADMIN', 'org', null), target('VIEWER', 'other'))).toBe(false);
    expect(canAdministerUser(actor('BU_ADMIN'), target('STOCK_MANAGER'))).toBe(true);
    expect(canAdministerUser(actor('BU_ADMIN'), target('STOCK_MANAGER', 'org', 'bu-b'))).toBe(false);
    expect(canAdministerUser(actor('BU_ADMIN'), target('SUPER_ADMIN', 'org', null))).toBe(false);
    expect(canAdministerUser(actor('STOCK_MANAGER'), target('VIEWER'))).toBe(false);
  });

  it('Administrador da Plataforma: Super Admins e Administradores da Plataforma', () => {
    const platform = actor('PLATFORM_ADMIN', null, null);
    expect(canAdministerUser(platform, target('SUPER_ADMIN', 'any', null))).toBe(true);
    expect(canAdministerUser(platform, target('PLATFORM_ADMIN', null, null))).toBe(true);
    expect(canAdministerUser(platform, target('BU_ADMIN'))).toBe(false);
  });
});
