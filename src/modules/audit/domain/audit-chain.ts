import { createHash } from 'node:crypto';

/**
 * Cadeia de hashes da trilha de auditoria (UC-A05 "Imutabilidade e Segurança" 2).
 *
 * Cada linha selada recebe um índice sequencial (chainIndex = anterior + 1), o hash da linha
 * anterior (prevHash; GENESIS na primeira) e o seu próprio hash: SHA-256 de um JSON canónico
 * com todas as colunas imutáveis da linha, o chainIndex e o prevHash. Alterar, apagar ou
 * reordenar qualquer linha selada quebra a cadeia a partir desse ponto.
 *
 * A ordem da cadeia é a do chainIndex (ordem de selagem), não a do seq: uma linha cuja
 * transação termina mais tarde recebe simplesmente o índice seguinte.
 */
export const AUDIT_CHAIN_GENESIS = '0'.repeat(64);
/** Versão do formato do conteúdo com hash (permite evoluir o formato sem invalidar a cadeia) */
export const AUDIT_CHAIN_VERSION = 1;

export interface AuditChainRow {
  id: string;
  seq: bigint | number | string;
  organizationId: string | null;
  userId: string | null;
  userEmail: string | null;
  action: string;
  result: string;
  severity: string;
  entityType: string;
  entityId: string | null;
  before: unknown;
  after: unknown;
  details: unknown;
  ip: string | null;
  userAgent: string | null;
  sessionId: string | null;
  createdAt: Date;
}

export interface SealedAuditChainRow extends AuditChainRow {
  chainIndex: bigint | number | string | null;
  prevHash: string | null;
  hash: string | null;
}

/** JSON determinístico: chaves ordenadas, sem espaços; undefined → null. */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'bigint') return JSON.stringify(value.toString());
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return 'null';
  return JSON.stringify(value);
}

/** Conteúdo com hash de uma linha (todas as colunas exceto o próprio hash). */
export function auditChainPayload(row: AuditChainRow, chainIndex: bigint | number | string, prevHash: string): string {
  return canonicalJson({
    v: AUDIT_CHAIN_VERSION,
    chainIndex: String(chainIndex),
    prevHash,
    id: row.id,
    seq: String(row.seq),
    organizationId: row.organizationId,
    userId: row.userId,
    userEmail: row.userEmail,
    action: row.action,
    result: row.result,
    severity: row.severity,
    entityType: row.entityType,
    entityId: row.entityId,
    before: row.before ?? null,
    after: row.after ?? null,
    details: row.details ?? null,
    ip: row.ip,
    userAgent: row.userAgent,
    sessionId: row.sessionId,
    createdAt: row.createdAt.toISOString(),
  });
}

export function computeAuditHash(row: AuditChainRow, chainIndex: bigint | number | string, prevHash: string): string {
  return createHash('sha256').update(auditChainPayload(row, chainIndex, prevHash), 'utf8').digest('hex');
}

export interface AuditSeal {
  id: string;
  chainIndex: bigint;
  prevHash: string;
  hash: string;
}

/**
 * Sela as linhas indicadas (já na ordem pretendida) a seguir à última linha selada.
 * `last` = null quando a cadeia ainda está vazia.
 */
export function sealAuditRows(rows: AuditChainRow[], last: { chainIndex: bigint; hash: string } | null): AuditSeal[] {
  let index = last?.chainIndex ?? 0n;
  let prev = last?.hash ?? AUDIT_CHAIN_GENESIS;
  return rows.map((row) => {
    index += 1n;
    const hash = computeAuditHash(row, index, prev);
    const seal = { id: row.id, chainIndex: index, prevHash: prev, hash };
    prev = hash;
    return seal;
  });
}

export type AuditChainBreakReason = 'INDEX_GAP' | 'PREV_HASH_MISMATCH' | 'HASH_MISMATCH';

export interface AuditChainBreak {
  chainIndex: string;
  id: string;
  reason: AuditChainBreakReason;
}

/**
 * Verificação incremental (as linhas chegam por lotes, ordenadas por chainIndex).
 * Pára no primeiro elo partido.
 */
export class AuditChainVerifier {
  private expectedIndex = 1n;
  private prevHash = AUDIT_CHAIN_GENESIS;
  private checked = 0;
  private broken: AuditChainBreak | null = null;

  /** Devolve false quando a cadeia está partida (não vale a pena continuar). */
  push(row: SealedAuditChainRow): boolean {
    if (this.broken) return false;
    const index = BigInt(String(row.chainIndex));
    if (index !== this.expectedIndex) return this.fail(String(this.expectedIndex), row.id, 'INDEX_GAP');
    if (row.prevHash !== this.prevHash) return this.fail(String(index), row.id, 'PREV_HASH_MISMATCH');
    if (!row.hash || computeAuditHash(row, index, this.prevHash) !== row.hash) return this.fail(String(index), row.id, 'HASH_MISMATCH');
    this.prevHash = row.hash;
    this.expectedIndex = index + 1n;
    this.checked += 1;
    return true;
  }

  result(): { ok: boolean; checked: number; lastIndex: string | null; lastHash: string | null; broken: AuditChainBreak | null } {
    return {
      ok: !this.broken,
      checked: this.checked,
      lastIndex: this.checked > 0 ? String(this.expectedIndex - 1n) : null,
      lastHash: this.checked > 0 ? this.prevHash : null,
      broken: this.broken,
    };
  }

  private fail(chainIndex: string, id: string, reason: AuditChainBreakReason): false {
    this.broken = { chainIndex, id, reason };
    return false;
  }
}

/** Verifica se o hash de uma linha selada corresponde ao seu conteúdo (detalhe de um evento). */
export function isAuditRowHashValid(row: SealedAuditChainRow): boolean | null {
  if (row.chainIndex === null || !row.prevHash || !row.hash) return null;
  return computeAuditHash(row, row.chainIndex, row.prevHash) === row.hash;
}
