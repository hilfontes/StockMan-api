import { InvalidDataError } from '../errors/domain.error';

const CODE_RE = /^[A-Z0-9][A-Z0-9-]{1,9}$/;

/** Códigos curtos (Organização, UN, Ponto de Stock): 2 a 10 caracteres, maiúsculas, dígitos e hífen. */
export function normalizeCode(code: string, label = 'Código'): string {
  const value = code?.trim().toUpperCase() ?? '';
  if (!CODE_RE.test(value)) {
    throw new InvalidDataError(`${label} deve ter 2 a 10 caracteres (letras, números ou hífen)`, 'INVALID_CODE');
  }
  return value;
}

export function requiredText(value: string | undefined, label: string, min = 2): string {
  const text = value?.trim() ?? '';
  if (text.length < min) throw new InvalidDataError(`${label} deve ter pelo menos ${min} caracteres`, 'INVALID_TEXT');
  return text;
}

export function optionalText(value: string | null | undefined): string | null {
  return value?.trim() || null;
}
