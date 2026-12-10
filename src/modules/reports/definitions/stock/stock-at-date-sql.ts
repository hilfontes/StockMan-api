import { Prisma } from '@prisma/client';
import type { ReportScope } from '../../domain/report-definition';
import { pointIds, signedQty } from '../report-sql';

/**
 * Saldo por ponto/produto reconstruído a partir do registo de movimentos (append-only) até ao
 * instante `cutoff` (exclusivo): Σ entradas − Σ saídas. Colunas: "stockPointId", "productId",
 * quantity, last_movement.
 */
export function reconstructedBalancesSql(scope: ReportScope, cutoff: Date): Prisma.Sql {
  return Prisma.sql`
    SELECT m."stockPointId", m."productId", SUM(${signedQty('m')}) AS quantity, MAX(m."createdAt") AS last_movement
    FROM stock_movements m
    WHERE m."organizationId" = ${scope.organizationId}::uuid
      AND m."stockPointId" = ANY(${pointIds(scope)})
      AND m."createdAt" < ${cutoff}
    GROUP BY m."stockPointId", m."productId"`;
}

/** Saldos atuais (tabela de saldos), com as mesmas colunas */
export function currentBalancesSql(scope: ReportScope): Prisma.Sql {
  return Prisma.sql`
    SELECT sb."stockPointId", sb."productId", sb.quantity, sb."lastMovementAt" AS last_movement
    FROM stock_balances sb
    WHERE sb."organizationId" = ${scope.organizationId}::uuid AND sb."stockPointId" = ANY(${pointIds(scope)})`;
}
