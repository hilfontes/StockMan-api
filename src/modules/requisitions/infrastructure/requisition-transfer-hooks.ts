import { Prisma } from '@prisma/client';
import { buildAuditData } from '@/shared/infrastructure/audit/prisma-audit-log.adapter';
import { Tx, recordEvent, round } from '@/shared/infrastructure/stock/stock-ledger';
import { revertFulfilment } from '../domain/requisition-policy';

/**
 * Ligação Remessa → Requisição chamada pelo módulo de remessas, na mesma transação.
 *
 * UC-T09 A4 / UC-T07 A1 — quando uma remessa gerada por uma requisição é cancelada (ou rejeitada
 * / recusada pelo destino), as suas quantidades deixam de contar como atendidas e a requisição
 * volta a "Em Análise" para poder ser atendida de novo.
 */
export const RequisitionTransferHooks = {
  async onTransferVoided(
    tx: Tx,
    input: { organizationId: string; transferId: string; actorId: string; reason: string; action: 'CANCELLED' | 'REJECTED' | 'DESTINATION_DECLINED' },
  ): Promise<void> {
    const transfer = await tx.transfer.findFirst({
      where: { id: input.transferId, organizationId: input.organizationId },
      select: { requisitionId: true, number: true, lines: { select: { productId: true, requestedQty: true, approvedQty: true } } },
    });
    if (!transfer?.requisitionId) return;

    // Bloqueia a requisição (concorrência com um atendimento simultâneo).
    await tx.$queryRaw`SELECT id FROM requisitions WHERE id = ${transfer.requisitionId}::uuid FOR UPDATE`;
    const requisition = await tx.requisition.findUnique({
      where: { id: transfer.requisitionId },
      select: { id: true, number: true, status: true, lines: { orderBy: { lineNo: 'asc' } } },
    });
    if (!requisition || ['DRAFT', 'REFUSED', 'CANCELLED'].includes(requisition.status)) return;

    const byProduct = new Map<string, number>();
    for (const l of transfer.lines) {
      const qty = Number(l.approvedQty ?? l.requestedQty);
      byProduct.set(l.productId, round((byProduct.get(l.productId) ?? 0) + qty));
    }
    const updates = revertFulfilment(
      requisition.lines.map((l) => ({
        id: l.id,
        productId: l.productId,
        requestedQty: Number(l.requestedQty),
        fulfilledQty: Number(l.fulfilledQty),
        closedQty: Number(l.closedQty),
      })),
      byProduct,
    );
    for (const u of updates) {
      await tx.requisitionLine.update({ where: { id: u.lineId }, data: { fulfilledQty: u.fulfilledQty } });
    }
    await tx.requisition.update({
      where: { id: requisition.id },
      data: { status: 'IN_ANALYSIS', balanceOpen: false, closedAt: null },
    });
    const label = input.action === 'CANCELLED' ? 'cancelada' : input.action === 'REJECTED' ? 'rejeitada' : 'recusada pelo destino';
    await recordEvent(tx, {
      organizationId: input.organizationId,
      documentType: 'REQUISITION',
      documentId: requisition.id,
      action: 'FULFILMENT_REVERTED',
      userId: input.actorId,
      comment: `Remessa ${transfer.number ?? ''} ${label}: ${input.reason}`,
      data: { transferId: input.transferId, transferNumber: transfer.number, previousStatus: requisition.status },
    });
    await tx.auditLog.create({
      data: buildAuditData({
        organizationId: input.organizationId,
        userId: input.actorId,
        action: 'REQUISITION_FULFILMENT_REVERTED',
        entityType: 'Requisition',
        entityId: requisition.id,
        before: { status: requisition.status },
        after: { status: 'IN_ANALYSIS', transferId: input.transferId },
      }),
    });
  },

  /**
   * UC-T04 A1 + UC-T09 A3 — remessa de atendimento expedida com menos do que o aprovado e saldo
   * cancelado: a diferença deixa de contar como atendida e a requisição fica "Atendida
   * Parcialmente" com saldo em aberto, para novo atendimento ou fecho do saldo.
   */
  async onTransferShortShipped(
    tx: Tx,
    input: { organizationId: string; transferId: string; transferNumber: string; actorId: string; shortfalls: { productId: string; quantity: number }[] },
  ): Promise<void> {
    if (!input.shortfalls.length) return;
    const transfer = await tx.transfer.findFirst({
      where: { id: input.transferId, organizationId: input.organizationId },
      select: { requisitionId: true },
    });
    if (!transfer?.requisitionId) return;
    await tx.$queryRaw`SELECT id FROM requisitions WHERE id = ${transfer.requisitionId}::uuid FOR UPDATE`;
    const requisition = await tx.requisition.findUnique({
      where: { id: transfer.requisitionId },
      select: { id: true, status: true, lines: { orderBy: { lineNo: 'asc' } } },
    });
    if (!requisition || ['DRAFT', 'REFUSED', 'CANCELLED'].includes(requisition.status)) return;

    const byProduct = new Map<string, number>();
    for (const s of input.shortfalls) byProduct.set(s.productId, round((byProduct.get(s.productId) ?? 0) + s.quantity));
    const updates = revertFulfilment(
      requisition.lines.map((l) => ({
        id: l.id,
        productId: l.productId,
        requestedQty: Number(l.requestedQty),
        fulfilledQty: Number(l.fulfilledQty),
        closedQty: Number(l.closedQty),
      })),
      byProduct,
    );
    for (const u of updates) {
      await tx.requisitionLine.update({ where: { id: u.lineId }, data: { fulfilledQty: u.fulfilledQty } });
    }
    const nextStatus = requisition.status === 'IN_ANALYSIS' ? 'IN_ANALYSIS' : 'PARTIALLY_FULFILLED';
    await tx.requisition.update({
      where: { id: requisition.id },
      data: { status: nextStatus, balanceOpen: nextStatus === 'PARTIALLY_FULFILLED', closedAt: null },
    });
    await recordEvent(tx, {
      organizationId: input.organizationId,
      documentType: 'REQUISITION',
      documentId: requisition.id,
      action: 'FULFILMENT_REDUCED',
      userId: input.actorId,
      comment: `Remessa ${input.transferNumber} expedida com menos do que o aprovado; o saldo voltou a ficar em aberto.`,
      data: { transferId: input.transferId, shortfalls: input.shortfalls, previousStatus: requisition.status },
    });
    await tx.auditLog.create({
      data: buildAuditData({
        organizationId: input.organizationId,
        userId: input.actorId,
        action: 'REQUISITION_FULFILMENT_REDUCED',
        entityType: 'Requisition',
        entityId: requisition.id,
        before: { status: requisition.status },
        after: { status: nextStatus, transferId: input.transferId, shortfalls: input.shortfalls },
      }),
    });
  },
};
