import { Prisma } from '@prisma/client';
import type { StockKey, Tx } from './stock-ledger';
import { stockOutSignal } from './stock-out-signal';

/**
 * Alertas de reposição (UC-S11 — Reposição, passos 1, 2 e 7).
 *
 * Um par produto/ponto está "a repor" quando o stock está Sem Stock (≤ 0) ou Baixo
 * (≤ mínimo do ponto, ou do produto se o ponto não o definir) — a mesma regra dos KPIs do
 * Dashboard (UC-S07) e do estado do stock (UC-S06). Existe no máximo um alerta não fechado por
 * par (índice único parcial "replenishment_alerts_open_unique").
 *
 * `sync` é idempotente: abre os alertas em falta, atualiza o nível (LOW/OUT) e fecha os alertas
 * cujo stock voltou acima do mínimo ou cujo produto/ponto foi desativado. É chamado pelo
 * StockLedger após cada movimento (pares afetados) e pelas listagens (Organização inteira),
 * para refletir alterações de mínimos sem movimento.
 */
export const ReplenishmentAlerts = {
  async sync(tx: Tx | Prisma.TransactionClient, organizationId: string, keys?: StockKey[]): Promise<void> {
    if (keys && !keys.length) return;
    const filter = keys
      ? Prisma.sql`AND (sb."stockPointId", sb."productId") IN (
          SELECT * FROM unnest(${keys.map((k) => k.stockPointId)}::uuid[], ${keys.map((k) => k.productId)}::uuid[]))`
      : Prisma.empty;

    // Fecha alertas resolvidos (stock acima do mínimo) ou de produtos/pontos inativos.
    await tx.$executeRaw`
      UPDATE replenishment_alerts a
      SET status = 'CLOSED', "closedAt" = NOW(), "updatedAt" = NOW()
      FROM stock_balances sb
      JOIN products p ON p.id = sb."productId"
      JOIN stock_points sp ON sp.id = sb."stockPointId"
      WHERE a."organizationId" = ${organizationId}::uuid
        AND a.status <> 'CLOSED'
        AND sb."stockPointId" = a."stockPointId" AND sb."productId" = a."productId"
        AND (
          (sb.quantity > 0 AND sb.quantity > COALESCE(sb."minStock", p."defaultMinStock"))
          OR p.status <> 'ACTIVE' OR sp.status <> 'ACTIVE'
        )
        ${filter}`;

    // Abre os alertas em falta (sem duplicar — passo 2).
    const opened = await tx.$queryRaw<{ id: string; level: string }[]>`
      INSERT INTO replenishment_alerts (id, "organizationId", "stockPointId", "productId", status, level, "openedAt", "updatedAt")
      SELECT gen_random_uuid(), sb."organizationId", sb."stockPointId", sb."productId", 'OPEN',
             CASE WHEN sb.quantity <= 0 THEN 'OUT' ELSE 'LOW' END, NOW(), NOW()
      FROM stock_balances sb
      JOIN products p ON p.id = sb."productId"
      JOIN stock_points sp ON sp.id = sb."stockPointId"
      WHERE sb."organizationId" = ${organizationId}::uuid
        AND p.status = 'ACTIVE' AND sp.status = 'ACTIVE'
        AND (sb.quantity <= 0 OR sb.quantity <= COALESCE(sb."minStock", p."defaultMinStock"))
        ${filter}
      ON CONFLICT ("stockPointId", "productId") WHERE status <> 'CLOSED' DO NOTHING
      RETURNING id, level`;

    // Atualiza o nível dos alertas abertos (Baixo ↔ Sem Stock).
    const changed = await tx.$queryRaw<{ id: string; level: string }[]>`
      UPDATE replenishment_alerts a
      SET level = CASE WHEN sb.quantity <= 0 THEN 'OUT' ELSE 'LOW' END, "updatedAt" = NOW()
      FROM stock_balances sb
      WHERE a."organizationId" = ${organizationId}::uuid
        AND a.status <> 'CLOSED'
        AND sb."stockPointId" = a."stockPointId" AND sb."productId" = a."productId"
        AND a.level <> CASE WHEN sb.quantity <= 0 THEN 'OUT' ELSE 'LOW' END
        ${filter}
      RETURNING a.id, a.level`;

    // "Produto passa a Sem Stock" — notificado depois do commit (ver stock-out-signal).
    stockOutSignal.emitAlerts(organizationId, [...opened, ...changed].filter((a) => a.level === 'OUT').map((a) => a.id));
  },

  /**
   * UC-S11 passo 7 — "Em tratamento": um alerta fica IN_PROGRESS, ligado ao documento, enquanto
   * existir um documento aberto para o par ponto/produto:
   *   - remessa para o ponto (Rascunho, Submetida, Aprovada, Aguarda Destino, Em Trânsito);
   *   - requisição do ponto (Rascunho, Submetida, Em Análise, ou Atendida Parcialmente com saldo em aberto);
   *   - receção de fornecedor prevista ou em curso no ponto.
   * Mantém o documento já ligado enquanto estiver aberto; senão liga o mais recente; sem
   * documentos volta a OPEN. Idempotente. Chamado pelas listagens da Reposição (não pelo
   * StockLedger, para não pesar em cada movimento).
   */
  async syncProgress(tx: Tx | Prisma.TransactionClient, organizationId: string): Promise<void> {
    const openDocs = Prisma.sql`
      SELECT t."destinationStockPointId" AS sp, tl."productId" AS product, 'TRANSFER' AS doc_type,
             t.id AS doc_id, t.number AS doc_number, t."createdAt" AS created
      FROM transfers t JOIN transfer_lines tl ON tl."transferId" = t.id
      WHERE t."organizationId" = ${organizationId}::uuid
        AND t.status IN ('DRAFT', 'SUBMITTED', 'APPROVED', 'AWAITING_DESTINATION', 'SHIPPED')
      UNION ALL
      SELECT r."requestingStockPointId", rl."productId", 'REQUISITION', r.id, r.number, r."createdAt"
      FROM requisitions r JOIN requisition_lines rl ON rl."requisitionId" = r.id
      WHERE r."organizationId" = ${organizationId}::uuid
        AND (r.status IN ('DRAFT', 'SUBMITTED', 'IN_ANALYSIS') OR (r.status = 'PARTIALLY_FULFILLED' AND r."balanceOpen"))
      UNION ALL
      SELECT sr."stockPointId", srl."productId", 'SUPPLIER_RECEIPT', sr.id, sr.number, sr."createdAt"
      FROM supplier_receipts sr JOIN supplier_receipt_lines srl ON srl."receiptId" = sr.id
      WHERE sr."organizationId" = ${organizationId}::uuid AND sr.status IN ('EXPECTED', 'IN_PROGRESS')`;

    // Documento ligado já não está aberto → volta a OPEN (o passo seguinte pode ligar outro).
    await tx.$executeRaw`
      UPDATE replenishment_alerts a
      SET status = 'OPEN', "documentType" = NULL, "documentId" = NULL, "documentNumber" = NULL, "updatedAt" = NOW()
      WHERE a."organizationId" = ${organizationId}::uuid
        AND a.status = 'IN_PROGRESS'
        AND NOT EXISTS (
          SELECT 1 FROM (${openDocs}) d
          WHERE d.sp = a."stockPointId" AND d.product = a."productId" AND d.doc_id = a."documentId")`;

    // Alertas abertos com documento → IN_PROGRESS com o documento mais recente.
    await tx.$executeRaw`
      UPDATE replenishment_alerts a
      SET status = 'IN_PROGRESS', "documentType" = d.doc_type, "documentId" = d.doc_id,
          "documentNumber" = d.doc_number, "updatedAt" = NOW()
      FROM (
        SELECT DISTINCT ON (sp, product) sp, product, doc_type, doc_id, doc_number
        FROM (${openDocs}) x
        ORDER BY sp, product, created DESC
      ) d
      WHERE a."organizationId" = ${organizationId}::uuid
        AND a.status = 'OPEN'
        AND d.sp = a."stockPointId" AND d.product = a."productId"`;

    // O número do documento pode ter sido atribuído depois da ligação (rascunho → submetido).
    await tx.$executeRaw`
      UPDATE replenishment_alerts a
      SET "documentNumber" = COALESCE(t.number, r.number, sr.number), "updatedAt" = NOW()
      FROM replenishment_alerts a2
      LEFT JOIN transfers t ON a2."documentType" = 'TRANSFER' AND t.id = a2."documentId"
      LEFT JOIN requisitions r ON a2."documentType" = 'REQUISITION' AND r.id = a2."documentId"
      LEFT JOIN supplier_receipts sr ON a2."documentType" = 'SUPPLIER_RECEIPT' AND sr.id = a2."documentId"
      WHERE a.id = a2.id
        AND a."organizationId" = ${organizationId}::uuid
        AND a.status = 'IN_PROGRESS'
        AND a."documentNumber" IS DISTINCT FROM COALESCE(t.number, r.number, sr.number)`;
  },
};
