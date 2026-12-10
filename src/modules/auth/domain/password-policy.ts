/**
 * Política de passwords (UC-A02, critério 2.1) — aplicada à ativação da conta, à redefinição
 * por email e à alteração no perfil.
 */
export type PasswordRule = 'MIN_LENGTH' | 'UPPERCASE' | 'DIGIT' | 'SPECIAL';

export const PASSWORD_MIN_LENGTH = 8;

export const PASSWORD_RULE_MESSAGES: Record<PasswordRule, string> = {
  MIN_LENGTH: `Mínimo de ${PASSWORD_MIN_LENGTH} caracteres`,
  UPPERCASE: 'Pelo menos uma letra maiúscula (A-Z)',
  DIGIT: 'Pelo menos um número (0-9)',
  SPECIAL: 'Pelo menos um carácter especial (! @ # $ % ^ & * ( ) - _ = + [ ] { } | ; : \' " , . < > / ?)',
};

/** Qualquer carácter que não seja letra, número ou espaço conta como especial. */
const SPECIAL_RE = /[^A-Za-z0-9\s]/;

/** Regras não cumpridas (lista vazia = password válida). */
export function passwordViolations(password: string): PasswordRule[] {
  const violations: PasswordRule[] = [];
  if ((password ?? '').length < PASSWORD_MIN_LENGTH) violations.push('MIN_LENGTH');
  if (!/[A-Z]/.test(password ?? '')) violations.push('UPPERCASE');
  if (!/\d/.test(password ?? '')) violations.push('DIGIT');
  if (!SPECIAL_RE.test(password ?? '')) violations.push('SPECIAL');
  return violations;
}
