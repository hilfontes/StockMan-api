import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AuditLog, Prisma } from '@prisma/client';
import { PrismaService } from '@/shared/infrastructure/database/prisma.service';
import { AuditChainBreak, AuditChainVerifier, sealAuditRows } from '../domain/audit-chain';

/** Chave do advisory lock do PostgreSQL: nunca há duas selagens em simultâneo. */
const SEAL_LOCK_KEY = 53_100_501n;
const BATCH = 500;
/** Idade mínima das linhas seladas pela tarefa agendada (transações em curso já terminaram). */
const SCHEDULED_MIN_AGE_MS = 60_000;

export interface AuditChainVerification {
  ok: boolean;
  checked: number;
  sealedNow: number;
  unsealed: number;
  lastIndex: string | null;
  lastHash: string | null;
  broken: AuditChainBreak | null;
  verifiedAt: Date;
}

/**
 * Selagem da trilha de auditoria (cadeia de hashes) e verificação da integridade.
 * A base de dados só aceita, em audit_logs, o UPDATE que preenche chainIndex/prevHash/hash
 * de uma linha ainda não selada (trigger audit_logs_guard).
 */
@Injectable()
export class AuditChainService {
  private readonly logger = new Logger(AuditChainService.name);

  constructor(private readonly prisma: PrismaService) {}

  @Cron(CronExpression.EVERY_MINUTE, { name: 'audit-chain-seal' })
  async scheduledSeal(): Promise<void> {
    try {
      const sealed = await this.seal({ minAgeMs: SCHEDULED_MIN_AGE_MS, wait: false });
      if (sealed > 0) this.logger.log(`Auditoria: ${sealed} registo(s) selado(s)`);
    } catch (error: unknown) {
      this.logger.error('Falha ao selar a auditoria', error instanceof Error ? error.stack : String(error));
    }
  }

  /**
   * Sela as linhas por selar, por ordem de seq, a seguir à última linha selada.
   * wait = false: se outra selagem estiver em curso, não faz nada (tarefa agendada).
   */
  async seal(options: { minAgeMs: number; wait: boolean }): Promise<number> {
    return this.prisma.$transaction(
      async (tx) => {
        if (options.wait) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SEAL_LOCK_KEY}::bigint)`;
        } else {
          const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(${SEAL_LOCK_KEY}::bigint) AS locked`;
          if (!lock?.locked) return 0;
        }
        const lastRow = await tx.auditLog.findFirst({
          where: { chainIndex: { not: null } },
          orderBy: { chainIndex: 'desc' },
          select: { chainIndex: true, hash: true },
        });
        let last = lastRow?.chainIndex != null && lastRow.hash ? { chainIndex: lastRow.chainIndex, hash: lastRow.hash } : null;
        const cutoff = new Date(Date.now() - options.minAgeMs);
        let total = 0;
        for (;;) {
          const rows = await tx.auditLog.findMany({
            where: { chainIndex: null, createdAt: { lte: cutoff } },
            orderBy: { seq: 'asc' },
            take: BATCH,
          });
          if (rows.length === 0) break;
          const seals = sealAuditRows(rows, last);
          const updated = await tx.$executeRaw`
            UPDATE audit_logs AS a SET "chainIndex" = v.ci, "prevHash" = v.ph, "hash" = v.h
            FROM unnest(
              ${seals.map((s) => s.id)}::text[]::uuid[],
              ${seals.map((s) => s.chainIndex.toString())}::text[]::bigint[],
              ${seals.map((s) => s.prevHash)}::text[],
              ${seals.map((s) => s.hash)}::text[]
            ) AS v(id, ci, ph, h)
            WHERE a.id = v.id AND a."chainIndex" IS NULL AND a.hash IS NULL`;
          if (updated !== seals.length) {
            throw new Error(`Selagem da auditoria interrompida: ${updated} de ${seals.length} linhas atualizadas`);
          }
          const tail = seals[seals.length - 1];
          last = { chainIndex: tail.chainIndex, hash: tail.hash };
          total += seals.length;
          if (rows.length < BATCH) break;
        }
        return total;
      },
      { maxWait: 15_000, timeout: 120_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }

  /** Sela o que estiver por selar e recalcula toda a cadeia (pára no primeiro elo partido). */
  async verify(): Promise<AuditChainVerification> {
    const sealedNow = await this.seal({ minAgeMs: 0, wait: true });
    const verifier = new AuditChainVerifier();
    let cursor: bigint | null = null;
    for (;;) {
      const rows: AuditLog[] = await this.prisma.auditLog.findMany({
        where: { chainIndex: cursor === null ? { not: null } : { gt: cursor } },
        orderBy: { chainIndex: 'asc' },
        take: 1000,
      });
      if (rows.length === 0) break;
      let ok = true;
      for (const row of rows) {
        ok = verifier.push(row);
        if (!ok) break;
      }
      if (!ok) break;
      cursor = rows[rows.length - 1].chainIndex;
      if (rows.length < 1000) break;
    }
    const unsealed = await this.prisma.auditLog.count({ where: { chainIndex: null } });
    return { ...verifier.result(), sealedNow, unsealed, verifiedAt: new Date() };
  }
}
