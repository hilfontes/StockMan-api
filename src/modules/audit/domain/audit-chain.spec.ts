import {
  AUDIT_CHAIN_GENESIS,
  AuditChainRow,
  AuditChainVerifier,
  SealedAuditChainRow,
  canonicalJson,
  computeAuditHash,
  isAuditRowHashValid,
  sealAuditRows,
} from './audit-chain';

const row = (n: number, extra: Partial<AuditChainRow> = {}): AuditChainRow => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  seq: BigInt(n),
  organizationId: 'org-1',
  userId: 'user-1',
  userEmail: 'a@b.c',
  action: 'TRANSFER_CREATED',
  result: 'SUCCESS',
  severity: 'LOW',
  entityType: 'Transfer',
  entityId: `t-${n}`,
  before: null,
  after: { number: `REM-${n}`, lines: [{ qty: 1.5, sku: 'X' }] },
  details: null,
  ip: '10.0.0.1',
  userAgent: 'jest',
  sessionId: null,
  createdAt: new Date(Date.UTC(2026, 11, 10, 12, 0, n)),
  ...extra,
});

function sealed(rows: AuditChainRow[]): SealedAuditChainRow[] {
  const seals = sealAuditRows(rows, null);
  return rows.map((r, i) => ({ ...r, chainIndex: seals[i].chainIndex, prevHash: seals[i].prevHash, hash: seals[i].hash }));
}

function verify(rows: SealedAuditChainRow[]) {
  const v = new AuditChainVerifier();
  for (const r of rows) if (!v.push(r)) break;
  return v.result();
}

describe('Cadeia de hashes da auditoria (UC-A05)', () => {
  it('JSON canónico não depende da ordem das chaves', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { y: 1, x: 2 }], c: null } })).toBe(canonicalJson({ a: { c: null, d: [2, { x: 2, y: 1 }] }, b: 1 }));
    expect(canonicalJson({ a: undefined, b: 1n })).toBe('{"b":"1"}');
  });

  it('o hash é determinístico e depende do conteúdo, do índice e do hash anterior', () => {
    const r = row(1);
    const h = computeAuditHash(r, 1n, AUDIT_CHAIN_GENESIS);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(computeAuditHash({ ...r, after: { lines: [{ sku: 'X', qty: 1.5 }], number: 'REM-1' } }, 1, AUDIT_CHAIN_GENESIS)).toBe(h);
    expect(computeAuditHash(r, 2n, AUDIT_CHAIN_GENESIS)).not.toBe(h);
    expect(computeAuditHash(r, 1n, 'f'.repeat(64))).not.toBe(h);
    expect(computeAuditHash({ ...r, severity: 'HIGH' }, 1n, AUDIT_CHAIN_GENESIS)).not.toBe(h);
  });

  it('sela em sequência a partir do génese ou da última linha selada', () => {
    const seals = sealAuditRows([row(1), row(2), row(3)], null);
    expect(seals.map((s) => s.chainIndex)).toEqual([1n, 2n, 3n]);
    expect(seals[0].prevHash).toBe(AUDIT_CHAIN_GENESIS);
    expect(seals[1].prevHash).toBe(seals[0].hash);
    const more = sealAuditRows([row(4)], { chainIndex: 3n, hash: seals[2].hash });
    expect(more[0]).toMatchObject({ chainIndex: 4n, prevHash: seals[2].hash });
  });

  it('a verificação aceita uma cadeia íntegra', () => {
    const rows = sealed([row(1), row(2), row(3)]);
    expect(verify(rows)).toMatchObject({ ok: true, checked: 3, lastIndex: '3', lastHash: rows[2].hash, broken: null });
    expect(isAuditRowHashValid(rows[1])).toBe(true);
  });

  it('a cadeia vazia é íntegra', () => {
    expect(verify([])).toMatchObject({ ok: true, checked: 0, lastIndex: null });
  });

  it('deteta uma linha alterada (hash não corresponde)', () => {
    const rows = sealed([row(1), row(2), row(3)]);
    rows[1] = { ...rows[1], after: { number: 'REM-FALSO' } };
    expect(verify(rows)).toMatchObject({ ok: false, checked: 1, broken: { chainIndex: '2', reason: 'HASH_MISMATCH' } });
    expect(isAuditRowHashValid(rows[1])).toBe(false);
  });

  it('deteta uma linha eliminada (salto no índice)', () => {
    const rows = sealed([row(1), row(2), row(3)]);
    expect(verify([rows[0], rows[2]])).toMatchObject({ ok: false, broken: { chainIndex: '2', reason: 'INDEX_GAP' } });
  });

  it('deteta uma linha recalculada isoladamente (prevHash não corresponde ao elo anterior)', () => {
    const rows = sealed([row(1), row(2), row(3)]);
    const forgedPrev = 'a'.repeat(64);
    rows[1] = { ...rows[1], prevHash: forgedPrev, hash: computeAuditHash(rows[1], 2n, forgedPrev) };
    expect(verify(rows)).toMatchObject({ ok: false, broken: { chainIndex: '2', reason: 'PREV_HASH_MISMATCH' } });
  });

  it('linha por selar não tem validação de hash', () => {
    expect(isAuditRowHashValid({ ...row(1), chainIndex: null, prevHash: null, hash: null })).toBeNull();
  });
});
