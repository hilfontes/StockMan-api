export const PASSWORD_HASHER = Symbol('IPasswordHasher');
export const TOKEN_GENERATOR = Symbol('ITokenGenerator');

export interface IPasswordHasher {
  hash(plain: string): Promise<string>;
  compare(plain: string, hash: string): Promise<boolean>;
}

/** Tokens de uso único (ativação de conta). Só o hash é guardado na base de dados. */
export interface ITokenGenerator {
  generate(): { token: string; hash: string };
  hash(token: string): string;
}
