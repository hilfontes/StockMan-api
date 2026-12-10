import { Inject, Injectable } from '@nestjs/common';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { AuthContext } from '@/shared/domain/auth-context';
import { AccessDeniedError, DomainError, EntityNotFoundError, InvalidDataError } from '@/shared/domain/errors/domain.error';
import { InsufficientStockError, LotUnavailableError, StockShortfall } from '@/shared/domain/errors/stock.errors';
import {
  ITransferRepository,
  PointInfo,
  ProductInfo,
  ReceivePlanRow,
  TRANSFER_REPOSITORY,
  TransferHeader,
} from '../../domain/transfer-repository.interface';
import {
  TransferStatus,
  TransferViewer,
  approvalRoute,
  assertAction,
  resolveTransferType,
} from '../../domain/transfer-policy';
import {
  LotAllocation,
  RESOLUTIONS_BY_TYPE,
  allocateFefo,
  isExpired,
  receiptOutcome,
  resolutionEffects,
} from '../../domain/transfer-stock-rules';
import {
  ApproveTransferDto,
  ReceiveTransferDto,
  ResolveDiscrepancyDto,
  SaveTransferDto,
  ShipTransferDto,
} from '../dtos/transfer.dtos';
import { TransferAccessService } from './transfer-access.service';
import { TransferNotices } from './transfer-notices';

const MANAGERS = ['SUPER_ADMIN', 'BU_ADMIN', 'STOCK_MANAGER'];
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const dateOrNull = (s?: string) => (s ? new Date(s) : null);

/** Submissão (UC-T02 7–8): numeração, aprovação automática ou dupla aprovação. */
@Injectable()
export class TransferSubmitter {
  constructor(
    @Inject(TRANSFER_REPOSITORY) private readonly transfers: ITransferRepository,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
    private readonly access: TransferAccessService,
    private readonly notices: TransferNotices,
  ) {}

  async submit(actor: AuthContext, id: string): Promise<TransferStatus> {
    const { viewer, header } = await this.access.load(actor, id);
    assertAction(viewer, header, 'SUBMIT');
    if (!header.lines.length) throw new InvalidDataError('Adicione pelo menos uma linha antes de submeter');
    const [origin, destination] = await this.pointPair(viewer.organizationId, header);
    if (!origin.active || !origin.canSendTransfers) throw new InvalidDataError(`O ponto "${origin.name}" não pode enviar remessas`);
    if (!destination.active || !destination.canReceiveTransfers) {
      throw new InvalidDataError(`O ponto "${destination.name}" não pode receber remessas`);
    }
    await assertAvailable(this.transfers, header.originStockPointId, header.lines.map((l) => ({ productId: l.productId, quantity: l.requestedQty })));

    const route = approvalRoute({
      sameBusinessUnit: origin.businessUnitId === destination.businessUnitId,
      originRequiresInternalApproval: origin.requiresInternalTransferApproval,
    });
    const status = await this.transfers.submit({
      id,
      organizationId: viewer.organizationId,
      actorId: actor.userId,
      origin,
      autoApprove: route.autoApprove,
      requiresDestinationApproval: route.requiresDestinationApproval,
    });
    await this.audit.record({ organizationId: viewer.organizationId, userId: actor.userId, action: 'TRANSFER_SUBMITTED', entityType: 'Transfer', entityId: id, after: { status } });
    await this.notices.send(actor, id, 'SUBMITTED');
    return status;
  }

  async pointPair(organizationId: string, h: TransferHeader): Promise<[PointInfo, PointInfo]> {
    const points = await this.transfers.points(organizationId, [h.originStockPointId, h.destinationStockPointId]);
    return [points.find((p) => p.id === h.originStockPointId)!, points.find((p) => p.id === h.destinationStockPointId)!];
  }
}

/** Verifica o disponível na origem (regra 4.2) antes de chegar à transação. */
async function assertAvailable(repo: ITransferRepository, stockPointId: string, items: { productId: string; quantity: number }[]) {
  const snaps = await repo.stockSnapshots(stockPointId, items.map((i) => i.productId));
  const shortfalls: StockShortfall[] = [];
  for (const i of items) {
    const s = snaps.get(i.productId);
    const available = s ? r3(s.quantity - s.reserved) : 0;
    if (i.quantity > available + 1e-9) shortfalls.push({ stockPointId, productId: i.productId, requested: i.quantity, available: Math.max(available, 0) });
  }
  if (shortfalls.length) throw new InsufficientStockError(shortfalls);
}

/** UC-T02 — criar/editar rascunho e (opcionalmente) submeter. */
@Injectable()
export class SaveTransferUseCase {
  constructor(
    @Inject(TRANSFER_REPOSITORY) private readonly transfers: ITransferRepository,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
    private readonly access: TransferAccessService,
    private readonly submitter: TransferSubmitter,
  ) {}

  async execute(actor: AuthContext, dto: SaveTransferDto, id?: string): Promise<{ id: string; status: TransferStatus }> {
    const viewer = await this.access.viewer(actor);
    if (!MANAGERS.includes(actor.role)) throw new AccessDeniedError('Não tem permissão para criar remessas');
    if (id) {
      const { header } = await this.access.load(actor, id);
      assertAction(viewer, header, 'EDIT');
    }
    const { origin, destination } = await this.validatePoints(viewer, dto.originStockPointId, dto.destinationStockPointId);
    const lines = await this.validateLines(viewer.organizationId, dto.lines);
    if (dto.expectedShipDate && dto.expectedArrivalDate && dto.expectedArrivalDate < dto.expectedShipDate) {
      throw new InvalidDataError('A data prevista de chegada não pode ser anterior à de expedição');
    }

    const savedId = await this.transfers.saveDraft({
      id,
      organizationId: viewer.organizationId,
      actorId: actor.userId,
      origin,
      destination,
      type: resolveTransferType(origin.businessUnitId, destination.businessUnitId, dto.type),
      priority: dto.priority ?? 'NORMAL',
      expectedShipDate: dateOrNull(dto.expectedShipDate),
      expectedArrivalDate: dateOrNull(dto.expectedArrivalDate),
      notes: dto.notes?.trim() || null,
      lines,
    });
    await this.audit.record({
      organizationId: viewer.organizationId,
      userId: actor.userId,
      action: id ? 'TRANSFER_DRAFT_UPDATED' : 'TRANSFER_CREATED',
      entityType: 'Transfer',
      entityId: savedId,
      after: { origin: origin.id, destination: destination.id, lines: lines.length },
    });
    if (!dto.submit) return { id: savedId, status: 'DRAFT' };
    const status = await this.submitter.submit(actor, savedId);
    return { id: savedId, status };
  }

  async validatePoints(viewer: TransferViewer & { organizationId: string }, originId: string, destinationId: string) {
    if (originId === destinationId) throw new InvalidDataError('O ponto de destino não pode ser igual ao de origem');
    const points = await this.transfers.points(viewer.organizationId, [originId, destinationId]);
    const origin = points.find((p) => p.id === originId);
    const destination = points.find((p) => p.id === destinationId);
    // Pontos de outra Organização nem são encontrados (regra 4.9).
    if (!origin) throw new EntityNotFoundError('Ponto de Stock', originId);
    if (!destination) throw new EntityNotFoundError('Ponto de Stock', destinationId);
    if (!viewer.accessiblePointIds.has(origin.id)) throw new AccessDeniedError('Não tem acesso ao ponto de origem');
    if (!origin.active || !origin.businessUnitActive || !origin.canSendTransfers) {
      throw new InvalidDataError(`O ponto "${origin.name}" não está ativo ou não pode enviar remessas`);
    }
    if (!destination.active || !destination.businessUnitActive || !destination.canReceiveTransfers) {
      throw new InvalidDataError(`O ponto "${destination.name}" não está ativo ou não pode receber remessas`);
    }
    return { origin, destination };
  }

  private async validateLines(organizationId: string, input: SaveTransferDto['lines']) {
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const l of input) {
      if (seen.has(l.productId)) duplicates.add(l.productId);
      seen.add(l.productId);
    }
    const products = new Map((await this.transfers.products(organizationId, [...seen])).map((p) => [p.id, p]));
    if (duplicates.size) {
      const names = [...duplicates].map((id) => products.get(id)?.name ?? id).join(', ');
      throw new InvalidDataError(`Produto repetido: ${names}. Some as quantidades numa única linha.`, 'TRANSFER_DUPLICATE_PRODUCT');
    }
    for (const l of input) {
      const p = products.get(l.productId);
      if (!p) throw new EntityNotFoundError('Produto', l.productId);
      if (!p.active) throw new InvalidDataError(`O produto "${p.name}" está inativo`, 'PRODUCT_INACTIVE');
    }
    return input.map((l) => ({
      productId: l.productId,
      quantity: r3(l.quantity),
      lotNumber: products.get(l.productId)!.tracksExpiry ? l.lotNumber?.trim() || null : null,
      notes: l.notes?.trim() || null,
    }));
  }
}

/** UC-T02 A4/A6, UC-T03, UC-T04, UC-T05, UC-T06, UC-T07 — transições do ciclo de vida. */
@Injectable()
export class TransferWorkflowUseCases {
  constructor(
    @Inject(TRANSFER_REPOSITORY) private readonly transfers: ITransferRepository,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
    private readonly access: TransferAccessService,
    private readonly submitter: TransferSubmitter,
    private readonly saver: SaveTransferUseCase,
    private readonly notices: TransferNotices,
  ) {}

  private async log(actor: AuthContext, action: string, id: string, after?: unknown) {
    await this.audit.record({ organizationId: actor.organizationId, userId: actor.userId, action, entityType: 'Transfer', entityId: id, after });
  }

  submit(actor: AuthContext, id: string) {
    return this.submitter.submit(actor, id);
  }

  async withdraw(actor: AuthContext, id: string): Promise<void> {
    const { viewer, header } = await this.access.load(actor, id);
    assertAction(viewer, header, 'WITHDRAW');
    await this.transfers.withdraw(viewer.organizationId, id, actor.userId);
    await this.log(actor, 'TRANSFER_WITHDRAWN', id);
  }

  async delete(actor: AuthContext, id: string): Promise<void> {
    const { viewer, header } = await this.access.load(actor, id);
    assertAction(viewer, header, 'DELETE');
    await this.transfers.deleteDraft(viewer.organizationId, id, actor.userId);
    await this.log(actor, 'TRANSFER_DRAFT_DELETED', id);
  }

  async duplicate(actor: AuthContext, id: string): Promise<{ id: string }> {
    const { viewer, header } = await this.access.load(actor, id);
    assertAction(viewer, header, 'DUPLICATE');
    const lines = header.lines.filter((l) => !l.unexpected && l.requestedQty > 0);
    const created = await this.saver.execute(actor, {
      originStockPointId: header.originStockPointId,
      destinationStockPointId: header.destinationStockPointId,
      type: header.type === 'REPLENISHMENT' ? 'REPLENISHMENT' : undefined,
      priority: header.priority,
      lines: lines.map((l) => ({ productId: l.productId, quantity: l.requestedQty, lotNumber: l.lotNumber ?? undefined })),
    });
    await this.log(actor, 'TRANSFER_DUPLICATED', created.id, { sourceId: id });
    return { id: created.id };
  }

  async approve(actor: AuthContext, id: string, dto: ApproveTransferDto): Promise<TransferStatus> {
    const { viewer, header } = await this.access.load(actor, id);
    assertAction(viewer, header, 'APPROVE');
    const byLine = new Map((dto.lines ?? []).map((l) => [l.lineId, l]));
    for (const lineId of byLine.keys()) {
      if (!header.lines.some((l) => l.id === lineId)) throw new InvalidDataError('Linha inexistente nesta remessa');
    }
    const comment = dto.comment?.trim() || null;
    const lines = header.lines.map((l) => {
      const input = byLine.get(l.id);
      const approvedQty = r3(input ? input.approvedQty : l.requestedQty);
      if (approvedQty > l.requestedQty + 1e-9) {
        throw new InvalidDataError('A quantidade aprovada não pode exceder a pedida');
      }
      const note = input?.note?.trim() || null;
      if (approvedQty < l.requestedQty && !note && !comment) {
        throw new InvalidDataError('Indique um comentário para as linhas com quantidade reduzida ou excluídas', 'APPROVAL_COMMENT_REQUIRED');
      }
      return { lineId: l.id, productId: l.productId, approvedQty, note };
    });
    if (!lines.some((l) => l.approvedQty > 0)) {
      throw new InvalidDataError('Nenhuma linha aprovada: para não autorizar a remessa use "Rejeitar"');
    }
    const nextStatus = header.requiresDestinationApproval ? 'AWAITING_DESTINATION' : 'APPROVED';
    await this.transfers.approve({
      id,
      organizationId: viewer.organizationId,
      actorId: actor.userId,
      originStockPointId: header.originStockPointId,
      nextStatus,
      lines,
      comment,
    });
    await this.log(actor, 'TRANSFER_APPROVED', id, {
      status: nextStatus,
      selfApproval: header.createdById === actor.userId,
      changed: lines.filter((l, i) => l.approvedQty !== header.lines[i]!.requestedQty),
    });
    await this.notices.send(actor, id, 'APPROVED');
    return nextStatus;
  }

  /** UC-T03 A4 — aprovação em massa; as que falham ficam por aprovar com o motivo. */
  async bulkApprove(actor: AuthContext, ids: string[]) {
    const approved: string[] = [];
    const failed: { id: string; reason: string }[] = [];
    for (const id of ids) {
      try {
        await this.approve(actor, id, {});
        approved.push(id);
      } catch (error: unknown) {
        if (!(error instanceof DomainError)) throw error;
        failed.push({ id, reason: error.message });
      }
    }
    return { approved, failed };
  }

  async reject(actor: AuthContext, id: string, reason: string): Promise<void> {
    const { viewer, header } = await this.access.load(actor, id);
    assertAction(viewer, header, 'REJECT');
    await this.transfers.reject(viewer.organizationId, id, actor.userId, reason.trim());
    await this.log(actor, 'TRANSFER_REJECTED', id, { reason });
    await this.notices.send(actor, id, 'REJECTED', { reason: reason.trim() });
  }

  async accept(actor: AuthContext, id: string): Promise<void> {
    const { viewer, header } = await this.access.load(actor, id);
    assertAction(viewer, header, 'ACCEPT');
    await this.transfers.accept(viewer.organizationId, id, actor.userId);
    await this.log(actor, 'TRANSFER_DESTINATION_ACCEPTED', id);
    await this.notices.send(actor, id, 'ACCEPTED');
  }

  async decline(actor: AuthContext, id: string, reason: string): Promise<void> {
    const { viewer, header } = await this.access.load(actor, id);
    assertAction(viewer, header, 'DECLINE');
    await this.transfers.decline(header, actor.userId, reason.trim());
    await this.log(actor, 'TRANSFER_DESTINATION_DECLINED', id, { reason });
    await this.notices.send(actor, id, 'DECLINED', { reason: reason.trim() });
  }

  async cancel(actor: AuthContext, id: string, reason: string): Promise<void> {
    const { viewer, header } = await this.access.load(actor, id);
    assertAction(viewer, header, 'CANCEL');
    await this.transfers.cancel(header, actor.userId, reason.trim());
    await this.log(actor, 'TRANSFER_CANCELLED', id, { reason, previousStatus: header.status });
    await this.notices.send(actor, id, 'CANCELLED', { reason: reason.trim(), previousStatus: header.status });
  }

  async ship(actor: AuthContext, id: string, dto: ShipTransferDto): Promise<{ remainderTransferId: string | null }> {
    const { viewer, header } = await this.access.load(actor, id);
    assertAction(viewer, header, 'SHIP');
    const [origin] = await this.submitter.pointPair(viewer.organizationId, header);
    const products = new Map((await this.transfers.products(viewer.organizationId, header.lines.map((l) => l.productId))).map((p) => [p.id, p]));
    const originLots = await this.transfers.originLots(header.originStockPointId, header.lines.map((l) => l.productId));
    const byLine = new Map(dto.lines.map((l) => [l.lineId, l]));
    for (const lineId of byLine.keys()) {
      if (!header.lines.some((l) => l.id === lineId)) throw new InvalidDataError('Linha inexistente nesta remessa');
    }

    const lines = header.lines
      .filter((l) => (l.approvedQty ?? 0) > 0)
      .map((l) => {
        const approvedQty = l.approvedQty ?? 0;
        const input = byLine.get(l.id);
        const shippedQty = r3(input ? input.shippedQty : approvedQty);
        const product = products.get(l.productId)!;
        if (shippedQty > approvedQty + 1e-9) {
          throw new InvalidDataError(`"${product.name}": a quantidade expedida não pode exceder a aprovada (${approvedQty})`);
        }
        const reason = input?.reason?.trim() || null;
        if (shippedQty < approvedQty && !reason) {
          throw new InvalidDataError(`"${product.name}": indique o motivo da redução da quantidade expedida`, 'SHIP_REASON_REQUIRED');
        }
        const lots = product.tracksExpiry && shippedQty > 0 ? pickLots(product, shippedQty, originLots.get(l.productId) ?? [], input?.lots) : [];
        // Regra 4.7 — valorização ao preço de custo da data da expedição.
        return { lineId: l.id, productId: l.productId, approvedQty, shippedQty, unitCost: product.costPrice, reason, lots };
      });
    if (!lines.some((l) => l.shippedQty > 0)) {
      throw new InvalidDataError('Nada a expedir: para anular a remessa use "Cancelar"');
    }

    const result = await this.transfers.ship({
      header,
      actorId: actor.userId,
      number: header.number!,
      origin,
      lines,
      remainder: dto.remainder ?? 'CANCEL',
      transport: {
        volumes: dto.volumes ?? null,
        transportMode: dto.transportMode ?? null,
        carrierName: dto.carrierName?.trim() || null,
        vehiclePlate: dto.vehiclePlate?.trim().toUpperCase() || null,
        driverName: dto.driverName?.trim() || null,
        shippedAt: dto.shippedAt ? new Date(dto.shippedAt) : new Date(),
      },
    });
    await this.log(actor, 'TRANSFER_SHIPPED', id, { lines: lines.length, remainder: result.remainderTransferId });
    await this.notices.send(actor, id, 'SHIPPED');
    return result;
  }

  async receive(actor: AuthContext, id: string, dto: ReceiveTransferDto): Promise<{ status: TransferStatus }> {
    const { viewer, header } = await this.access.load(actor, id);
    assertAction(viewer, header, 'RECEIVE');
    if (!dto.confirm) {
      await this.transfers.saveReceivingDraft(viewer.organizationId, id, actor.userId, {
        receivedVolumes: dto.receivedVolumes ?? null,
        lines: dto.lines,
        unexpected: dto.unexpected ?? [],
        savedAt: new Date().toISOString(),
        savedBy: actor.name,
      });
      return { status: 'SHIPPED' };
    }

    const key = (lineId: string, lot: string | null | undefined) => `${lineId}|${lot ?? ''}`;
    const counted = new Map(dto.lines.map((l) => [key(l.lineId, l.lotNumber), l]));
    const rows: ReceivePlanRow[] = [];
    const missing: string[] = [];
    const products = new Map(
      (await this.transfers.products(viewer.organizationId, [...header.lines.map((l) => l.productId), ...(dto.unexpected ?? []).map((u) => u.productId)])).map((p) => [p.id, p]),
    );

    for (const l of header.lines.filter((x) => (x.shippedQty ?? 0) > 0)) {
      const product = products.get(l.productId)!;
      const units = l.lots.length
        ? l.lots.map((lot) => ({ lot: { lotNumber: lot.lotNumber, expiryDate: lot.expiryDate }, shipped: lot.shippedQty }))
        : [{ lot: null, shipped: l.shippedQty ?? 0 }];
      for (const u of units) {
        const c = counted.get(key(l.id, u.lot?.lotNumber));
        if (!c) {
          missing.push(u.lot ? `${product.name} (lote ${u.lot.lotNumber})` : product.name);
          continue;
        }
        const received = r3(c.receivedQty);
        const damaged = r3(c.damagedQty ?? 0);
        const outcome = receiptOutcome({ shipped: u.shipped, received, damaged });
        rows.push({
          lineId: l.id,
          productId: l.productId,
          lot: u.lot,
          received,
          damaged,
          entered: outcome.entered,
          unitCost: l.unitCost ?? product.costPrice,
          notes: c.notes?.trim() || null,
          discrepancies: outcome.discrepancies,
        });
      }
    }
    if (missing.length) {
      throw new InvalidDataError(`Confira todas as linhas antes de confirmar. Em falta: ${missing.join(', ')}`, 'RECEIPT_INCOMPLETE');
    }

    let lineNo = Math.max(0, ...header.lines.map((l) => l.lineNo));
    const unexpected = (dto.unexpected ?? []).map((u) => {
      const product = products.get(u.productId);
      if (!product) throw new EntityNotFoundError('Produto', u.productId);
      const received = r3(u.receivedQty);
      const damaged = r3(u.damagedQty ?? 0);
      if (received + damaged <= 0) throw new InvalidDataError(`"${product.name}": indique a quantidade recebida`);
      let lot: { lotNumber: string; expiryDate: Date } | null = null;
      if (product.tracksExpiry) {
        if (!u.lotNumber || !u.expiryDate) {
          throw new InvalidDataError(`"${product.name}" controla validade: indique lote e validade`, 'LOT_REQUIRED');
        }
        lot = { lotNumber: u.lotNumber.trim(), expiryDate: new Date(u.expiryDate) };
      }
      const outcome = receiptOutcome({ shipped: 0, received, damaged });
      return {
        lineNo: ++lineNo,
        productId: u.productId,
        lot,
        received,
        damaged,
        entered: 0,
        unitCost: product.costPrice,
        notes: u.notes?.trim() || null,
        discrepancies: outcome.discrepancies,
      };
    });

    const status = await this.transfers.receive({
      header,
      number: header.number!,
      actorId: actor.userId,
      receivedVolumes: dto.receivedVolumes ?? null,
      rows,
      unexpected,
    });
    await this.log(actor, 'TRANSFER_RECEIVED', id, {
      status,
      discrepancies: [...rows, ...unexpected].reduce((s, r) => s + r.discrepancies.length, 0),
    });
    await this.notices.send(actor, id, 'RECEIVED');
    return { status };
  }

  async refuse(actor: AuthContext, id: string, reason: string): Promise<{ returnTransferId: string }> {
    const { viewer, header } = await this.access.load(actor, id);
    assertAction(viewer, header, 'REFUSE');
    const [, destination] = await this.submitter.pointPair(viewer.organizationId, header);
    const result = await this.transfers.refuse({ header, number: header.number!, actorId: actor.userId, reason: reason.trim(), destination });
    await this.log(actor, 'TRANSFER_REFUSED', id, { reason, returnTransferId: result.returnTransferId });
    await this.notices.send(actor, id, 'REFUSED', { reason: reason.trim() });
    return result;
  }

  async resolveDiscrepancy(actor: AuthContext, id: string, discrepancyId: string, dto: ResolveDiscrepancyDto) {
    const { viewer, header } = await this.access.load(actor, id);
    const d = await this.transfers.findDiscrepancy(viewer.organizationId, discrepancyId);
    if (!d || d.transferId !== id) throw new EntityNotFoundError('Divergência', discrepancyId);
    assertAction(viewer, header, 'RESOLVE');
    if (d.status === 'RESOLVED') throw new InvalidDataError('Esta divergência já foi resolvida');
    if (d.status === 'DISPUTED') this.access.assertArbiter(actor, header);
    if (!RESOLUTIONS_BY_TYPE[d.type].includes(dto.resolution)) {
      throw new InvalidDataError('A resolução escolhida não se aplica a este tipo de divergência');
    }
    const effects = resolutionEffects(d.type, dto.resolution);
    if (effects.requiresResponsible && !dto.responsible) {
      throw new InvalidDataError('Indique o responsável pela perda em trânsito', 'RESPONSIBLE_REQUIRED');
    }
    const [origin, destination] = await this.submitter.pointPair(viewer.organizationId, header);
    const result = await this.transfers.resolveDiscrepancy({
      header,
      number: header.number!,
      origin,
      destination,
      discrepancy: d,
      resolution: dto.resolution,
      comment: dto.comment.trim(),
      responsible: effects.requiresResponsible ? (dto.responsible ?? null) : null,
      actorId: actor.userId,
      effects,
    });
    await this.log(actor, 'TRANSFER_DISCREPANCY_RESOLVED', id, { discrepancyId, resolution: dto.resolution, ...result });
    return result;
  }

  async disputeDiscrepancy(actor: AuthContext, id: string, discrepancyId: string, reason: string): Promise<void> {
    const { viewer, header } = await this.access.load(actor, id);
    const d = await this.transfers.findDiscrepancy(viewer.organizationId, discrepancyId);
    if (!d || d.transferId !== id) throw new EntityNotFoundError('Divergência', discrepancyId);
    assertAction(viewer, header, 'RESOLVE');
    if (d.status !== 'OPEN') throw new InvalidDataError('Só divergências abertas podem ser contestadas');
    await this.transfers.disputeDiscrepancy(viewer.organizationId, d, actor.userId, reason.trim());
    await this.log(actor, 'TRANSFER_DISCREPANCY_DISPUTED', id, { discrepancyId, reason });
  }

  async printGuide(actor: AuthContext, id: string): Promise<{ count: number }> {
    const { viewer, header } = await this.access.load(actor, id);
    assertAction(viewer, header, 'PRINT_GUIDE');
    const count = await this.transfers.recordGuidePrint(viewer.organizationId, id, actor.userId);
    return { count };
  }
}

/** Lotes a expedir: os indicados pelo operador (validados) ou a sugestão FEFO (regra 4.6). */
function pickLots(
  product: ProductInfo,
  quantity: number,
  available: { lotNumber: string; expiryDate: Date; quantity: number }[],
  chosen?: { lotNumber: string; quantity: number }[],
): LotAllocation[] {
  if (!chosen?.length) {
    const { allocations, shortfall } = allocateFefo(available, quantity);
    if (shortfall > 0) {
      throw new LotUnavailableError(
        product.name,
        `lotes não expirados insuficientes (faltam ${shortfall}). Reduza a quantidade com motivo ou registe um ajuste.`,
      );
    }
    return allocations;
  }
  const result: LotAllocation[] = [];
  for (const c of chosen.filter((x) => x.quantity > 0)) {
    const lot = available.find((a) => a.lotNumber === c.lotNumber);
    if (!lot) throw new LotUnavailableError(c.lotNumber, `não existe com stock no ponto de origem (${product.name})`);
    if (isExpired(lot.expiryDate)) throw new LotUnavailableError(c.lotNumber, 'está expirado e não pode ser expedido');
    if (c.quantity > lot.quantity + 1e-9) throw new LotUnavailableError(c.lotNumber, `só tem ${lot.quantity} disponível`);
    if (result.some((r) => r.lotNumber === c.lotNumber)) throw new InvalidDataError(`Lote ${c.lotNumber} repetido`);
    result.push({ lotNumber: lot.lotNumber, expiryDate: lot.expiryDate, quantity: r3(c.quantity) });
  }
  const total = r3(result.reduce((s, r) => s + r.quantity, 0));
  if (Math.abs(total - quantity) > 1e-9) {
    throw new InvalidDataError(`"${product.name}": a soma dos lotes (${total}) tem de ser igual à quantidade expedida (${quantity})`);
  }
  return result;
}
