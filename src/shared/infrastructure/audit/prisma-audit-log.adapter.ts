import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditEntry, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { PrismaService } from '../database/prisma.service';
import { RequestContext } from '../request-context/request-context';
import { defaultAuditResult, defaultAuditSeverity } from './audit-catalog';

@Injectable()
export class PrismaAuditLogAdapter implements IAuditLog {
  private readonly logger = new Logger(PrismaAuditLogAdapter.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(entry: AuditEntry): Promise<void> {
    try {
      await this.prisma.auditLog.create({ data: buildAuditData(entry) });
    } catch (error: unknown) {
      // A falha da auditoria é registada mas não esconde o erro original da operação.
      this.logger.error(`Falha ao registar auditoria ${entry.action}`, error instanceof Error ? error.stack : String(error));
      throw error;
    }
  }
}

/**
 * Dados de uma linha de auditoria com o contexto do pedido (IP, User-Agent, sessão, email).
 * Use também quando a auditoria tem de ser escrita dentro de uma transação:
 * `tx.auditLog.create({ data: buildAuditData(entry) })`.
 */
export function buildAuditData(entry: AuditEntry): Prisma.AuditLogUncheckedCreateInput {
  const context = RequestContext.current();
  const sameUser = !!context?.userId && context.userId === entry.userId;
  return {
    organizationId: entry.organizationId,
    userId: entry.userId,
    userEmail: entry.userEmail ?? (sameUser ? context?.userEmail : undefined) ?? null,
    action: entry.action,
    // Por omissão, o resultado e a criticidade do catálogo da auditoria (audit-catalog.ts)
    result: entry.result ?? defaultAuditResult(entry.action),
    severity: entry.severity ?? defaultAuditSeverity(entry.action),
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    before: toJson(entry.before),
    after: toJson(entry.after),
    details: toJson(entry.details),
    ip: context?.ip ?? null,
    userAgent: context?.userAgent ?? null,
    sessionId: entry.sessionId ?? (sameUser ? context?.sessionId : undefined) ?? null,
  };
}

function toJson(value: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  if (value === undefined || value === null) return Prisma.JsonNull;
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}
