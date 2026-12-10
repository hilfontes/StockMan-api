/**
 * Base de todos os erros de negócio. O GlobalExceptionFilter traduz `statusHint` para HTTP.
 */
export abstract class DomainError extends Error {
  /** Informação estruturada opcional (ex.: linhas sem stock disponível) devolvida em `details`. */
  public details?: unknown;

  protected constructor(
    message: string,
    public readonly code: string,
    public readonly statusHint: number = 422,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

/** Código de erro estável: sem acentos, espaços → "_" (ex.: "Receção de Fornecedor" → RECECAO_DE_FORNECEDOR). */
function codeOf(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .replace(/[^A-Za-z0-9]+/g, '_')
    .toUpperCase();
}

/** Registo inexistente OU pertencente a outra Organização (nunca revelamos a diferença). */
export class EntityNotFoundError extends DomainError {
  constructor(entity: string, id: string) {
    super(`${entity} "${id}" não encontrado(a)`, `${codeOf(entity)}_NOT_FOUND`, 404);
  }
}

export class DuplicateValueError extends DomainError {
  constructor(entity: string, field: string, value: string) {
    super(`Já existe ${entity} com ${field} "${value}"`, `${codeOf(entity)}_DUPLICATE_${codeOf(field)}`, 409);
  }
}

export class AccessDeniedError extends DomainError {
  constructor(message = 'Não tem permissão para esta operação') {
    super(message, 'ACCESS_DENIED', 403);
  }
}

export class BusinessRuleViolationError extends DomainError {
  constructor(message: string, code: string) {
    super(message, code, 422);
  }
}

export class InvalidDataError extends DomainError {
  constructor(message: string, code = 'INVALID_DATA') {
    super(message, code, 422);
  }
}
