import { Inject, Injectable } from '@nestjs/common';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { AuthContext } from '@/shared/domain/auth-context';
import { AccessDeniedError, EntityNotFoundError, InvalidDataError } from '@/shared/domain/errors/domain.error';
import { REQUESTER_ROLES, RequisitionStatus, assertAction, planFulfilment, remainingOf } from '../domain/requisition-policy';
import { IRequisitionRepository, PointInfo, REQUISITION_REPOSITORY, RequisitionState } from '../domain/requisition-repository.interface';
import { FulfilRequisitionDto, SaveRequisitionDto } from './requisition.dtos';
import { RequisitionAccessService, Viewer } from './requisition-access.service';
import { RequisitionNotices } from './requisition-notices';

const r3 = (n: number) => Math.round(n * 1000) / 1000;

function assertCanSupply(p: PointInfo): void {
  if (!p.active || !p.businessUnitActive || !p.canSendTransfers) {
    throw new InvalidDataError(`O ponto "${p.name}" não está ativo ou não pode enviar remessas`);
  }
}

function assertCanReceive(p: PointInfo): void {
  if (!p.active || !p.businessUnitActive || !p.canReceiveTransfers) {
    throw new InvalidDataError(`O ponto "${p.name}" não está ativo ou não pode receber remessas`);
  }
}

/** UC-T09 passos 1–4 — criar/editar rascunho e (opcionalmente) submeter. */
@Injectable()
export class SaveRequisitionUseCase {
  constructor(
    @Inject(REQUISITION_REPOSITORY) private readonly repo: IRequisitionRepository,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
    private readonly access: RequisitionAccessService,
    private readonly notices: RequisitionNotices,
  ) {}

  async execute(actor: AuthContext, dto: SaveRequisitionDto, id?: string, parentRequisitionId?: string): Promise<{ id: string; status: RequisitionStatus; number: string | null }> {
    const viewer = await this.access.viewer(actor);
    if (!REQUESTER_ROLES.includes(actor.role)) throw new AccessDeniedError('Não tem permissão para criar requisições');
    if (id) {
      const { state } = await this.access.load(actor, id);
      assertAction(viewer, state, 'EDIT');
    }
    const { requesting, supplying } = await this.validatePoints(viewer, dto.requestingStockPointId, dto.supplyingStockPointId);
    const lines = await this.validateLines(viewer.organizationId, dto.lines);

    const savedId = await this.repo.saveDraft({
      id,
      organizationId: viewer.organizationId,
      actorId: actor.userId,
      requesting,
      supplying,
      priority: dto.priority ?? 'NORMAL',
      neededBy: dto.neededBy ? new Date(dto.neededBy.slice(0, 10)) : null,
      justification: dto.justification?.trim() || null,
      parentRequisitionId: parentRequisitionId ?? null,
      lines,
    });
    await this.audit.record({
      organizationId: viewer.organizationId,
      userId: actor.userId,
      action: id ? 'REQUISITION_DRAFT_UPDATED' : parentRequisitionId ? 'REQUISITION_DUPLICATED' : 'REQUISITION_CREATED',
      entityType: 'Requisition',
      entityId: savedId,
      after: { requesting: requesting.id, supplying: supplying.id, lines: lines.length, parentRequisitionId },
    });
    if (!dto.submit) return { id: savedId, status: 'DRAFT', number: null };
    const number = await this.submit(actor, savedId);
    return { id: savedId, status: 'SUBMITTED', number };
  }

  /** Passo 4 — submeter: número REQ-<UN>-<ANO>-<SEQ> da UN requisitante. */
  async submit(actor: AuthContext, id: string): Promise<string> {
    const { viewer, state } = await this.access.load(actor, id);
    assertAction(viewer, state, 'SUBMIT');
    if (!state.lines.length) throw new InvalidDataError('Adicione pelo menos uma linha antes de submeter');
    const points = await this.repo.points(viewer.organizationId, [state.requestingStockPointId, state.supplyingStockPointId]);
    const requesting = points.find((p) => p.id === state.requestingStockPointId)!;
    const supplying = points.find((p) => p.id === state.supplyingStockPointId)!;
    assertCanReceive(requesting);
    assertCanSupply(supplying);
    const products = await this.repo.products(viewer.organizationId, state.lines.map((l) => l.productId));
    const inactive = products.filter((p) => !p.active);
    if (inactive.length) throw new InvalidDataError(`Produto(s) inativo(s): ${inactive.map((p) => p.name).join(', ')}`, 'PRODUCT_INACTIVE');
    const number = await this.repo.submit(viewer.organizationId, id, actor.userId, requesting);
    await this.audit.record({ organizationId: viewer.organizationId, userId: actor.userId, action: 'REQUISITION_SUBMITTED', entityType: 'Requisition', entityId: id, after: { number } });
    await this.notices.send(actor, id, 'SUBMITTED');
    return number;
  }

  async validatePoints(viewer: Viewer, requestingId: string, supplyingId: string): Promise<{ requesting: PointInfo; supplying: PointInfo }> {
    if (requestingId === supplyingId) throw new InvalidDataError('O ponto fornecedor não pode ser igual ao requisitante');
    const points = await this.repo.points(viewer.organizationId, [requestingId, supplyingId]);
    const requesting = points.find((p) => p.id === requestingId);
    const supplying = points.find((p) => p.id === supplyingId);
    // Pontos de outra Organização nem são encontrados (regra 7.12).
    if (!requesting) throw new EntityNotFoundError('Ponto de Stock', requestingId);
    if (!supplying) throw new EntityNotFoundError('Ponto de Stock', supplyingId);
    if (!viewer.accessiblePointIds.has(requesting.id)) throw new AccessDeniedError('Não tem acesso ao ponto requisitante');
    assertCanReceive(requesting);
    assertCanSupply(supplying);
    return { requesting, supplying };
  }

  private async validateLines(organizationId: string, input: SaveRequisitionDto['lines']) {
    if (!input.length) throw new InvalidDataError('Adicione pelo menos um produto');
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const l of input) {
      if (seen.has(l.productId)) duplicates.add(l.productId);
      seen.add(l.productId);
    }
    const products = new Map((await this.repo.products(organizationId, [...seen])).map((p) => [p.id, p]));
    if (duplicates.size) {
      const names = [...duplicates].map((id) => products.get(id)?.name ?? id).join(', ');
      throw new InvalidDataError(`Produto repetido: ${names}. Some as quantidades numa única linha.`, 'REQUISITION_DUPLICATE_PRODUCT');
    }
    for (const l of input) {
      const p = products.get(l.productId);
      if (!p) throw new EntityNotFoundError('Produto', l.productId);
      if (!p.active) throw new InvalidDataError(`O produto "${p.name}" está inativo`, 'PRODUCT_INACTIVE');
    }
    return input.map((l) => ({ productId: l.productId, quantity: r3(l.quantity), notes: l.notes?.trim() || null }));
  }
}

/** UC-T09 passos 5–7 e A1–A3 — análise, atendimento, recusa, cancelamento, saldo e duplicação. */
@Injectable()
export class RequisitionWorkflowUseCases {
  constructor(
    @Inject(REQUISITION_REPOSITORY) private readonly repo: IRequisitionRepository,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
    private readonly access: RequisitionAccessService,
    private readonly saver: SaveRequisitionUseCase,
    private readonly notices: RequisitionNotices,
  ) {}

  private async log(actor: AuthContext, action: string, id: string, after?: unknown, entityType = 'Requisition') {
    await this.audit.record({ organizationId: actor.organizationId, userId: actor.userId, action, entityType, entityId: id, after });
  }

  submit(actor: AuthContext, id: string) {
    return this.saver.submit(actor, id);
  }

  async delete(actor: AuthContext, id: string): Promise<void> {
    const { viewer, state } = await this.access.load(actor, id);
    assertAction(viewer, state, 'DELETE');
    await this.repo.deleteDraft(viewer.organizationId, id);
    await this.log(actor, 'REQUISITION_DRAFT_DELETED', id);
  }

  /** Passo 5 — o gestor do fornecedor abre a requisição (Em Análise). */
  async startAnalysis(actor: AuthContext, id: string): Promise<void> {
    const { viewer, state } = await this.access.load(actor, id);
    assertAction(viewer, state, 'START_ANALYSIS');
    await this.repo.startAnalysis(viewer.organizationId, id, actor.userId);
    await this.log(actor, 'REQUISITION_ANALYSIS_STARTED', id);
  }

  /** Passos 5–7 e A3 — atender: gera remessa Aprovada (stock reservado) ligada à requisição. */
  async fulfil(actor: AuthContext, id: string, dto: FulfilRequisitionDto): Promise<{ status: RequisitionStatus; transferId: string; transferNumber: string }> {
    const { viewer, state } = await this.access.load(actor, id);
    assertAction(viewer, state, 'FULFIL');
    const [requesting, supplying] = await this.pointPair(viewer.organizationId, state);
    assertCanSupply(supplying);
    assertCanReceive(requesting);

    const productIds = state.lines.map((l) => l.productId);
    const [products, snapshots] = await Promise.all([this.repo.products(viewer.organizationId, productIds), this.repo.stockSnapshots(supplying.id, productIds)]);
    const byId = new Map(products.map((p) => [p.id, p]));
    const quantities = new Map<string, number>();
    for (const l of dto.lines) quantities.set(l.lineId, r3((quantities.get(l.lineId) ?? 0) + l.quantity));
    for (const l of state.lines) {
      const p = byId.get(l.productId);
      if ((quantities.get(l.id) ?? 0) > 0 && p && !p.active) throw new InvalidDataError(`O produto "${p.name}" está inativo`, 'PRODUCT_INACTIVE');
    }
    const plan = planFulfilment({
      lines: state.lines.map((l) => ({ ...l, productName: byId.get(l.productId)?.name })),
      quantities,
      available: new Map([...snapshots].map(([pid, s]) => [pid, r3(s.quantity - s.reserved)])),
      keepBalanceOpen: dto.keepBalanceOpen ?? true,
    });

    const comment = dto.comment?.trim() || null;
    const result = await this.repo.fulfil({
      state,
      actorId: actor.userId,
      requesting,
      supplying,
      plan,
      unitCosts: new Map(products.map((p) => [p.id, p.costPrice])),
      comment,
    });
    await this.log(actor, plan.status === 'FULFILLED' ? 'REQUISITION_FULFILLED' : 'REQUISITION_PARTIALLY_FULFILLED', id, {
      transferId: result.transferId,
      transferNumber: result.transferNumber,
      lines: plan.transferLines,
      balanceOpen: plan.balanceOpen,
    });
    await this.log(
      actor,
      'TRANSFER_CREATED',
      result.transferId,
      { origin: supplying.id, destination: requesting.id, requisitionId: id, status: 'APPROVED', lines: plan.transferLines.length },
      'Transfer',
    );
    await this.notices.send(actor, id, 'FULFILLED', { transferNumber: result.transferNumber });
    return { status: plan.status, ...result };
  }

  /** A1 — recusar (motivo obrigatório). */
  async refuse(actor: AuthContext, id: string, reason: string): Promise<void> {
    const { viewer, state } = await this.access.load(actor, id);
    assertAction(viewer, state, 'REFUSE');
    await this.repo.refuse(viewer.organizationId, id, actor.userId, reason.trim());
    await this.log(actor, 'REQUISITION_REFUSED', id, { reason, previousStatus: state.status });
    await this.notices.send(actor, id, 'REFUSED', { reason: reason.trim() });
  }

  /** Cancelamento pelo requisitante antes de ser atendida (motivo obrigatório). */
  async cancel(actor: AuthContext, id: string, reason: string): Promise<void> {
    const { viewer, state } = await this.access.load(actor, id);
    assertAction(viewer, state, 'CANCEL');
    await this.repo.cancel(viewer.organizationId, id, actor.userId, reason.trim());
    await this.log(actor, 'REQUISITION_CANCELLED', id, { reason, previousStatus: state.status });
  }

  /** A3 — fechar o saldo em aberto (a requisição fica concluída como Atendida Parcialmente). */
  async closeBalance(actor: AuthContext, id: string, comment?: string): Promise<void> {
    const { viewer, state } = await this.access.load(actor, id);
    assertAction(viewer, state, 'CLOSE_BALANCE');
    await this.repo.closeBalance(state, actor.userId, comment?.trim() || null);
    await this.log(actor, 'REQUISITION_BALANCE_CLOSED', id, { closed: state.lines.map((l) => ({ productId: l.productId, quantity: remainingOf(l) })).filter((l) => l.quantity > 0) });
  }

  /** A2 — redirecionar o saldo para outro ponto fornecedor (nova requisição submetida). */
  async redirect(actor: AuthContext, id: string, supplyingStockPointId: string, comment?: string): Promise<{ id: string; number: string }> {
    const { viewer, state } = await this.access.load(actor, id);
    assertAction(viewer, state, 'REDIRECT');
    if (supplyingStockPointId === state.supplyingStockPointId) throw new InvalidDataError('Escolha um ponto fornecedor diferente do atual');
    const { requesting, supplying } = await this.saver.validatePoints(viewer, state.requestingStockPointId, supplyingStockPointId);
    const created = await this.repo.redirect({ state, actorId: actor.userId, requesting, newSupplying: supplying, comment: comment?.trim() || null });
    await this.log(actor, 'REQUISITION_REDIRECTED', id, { newRequisitionId: created.id, number: created.number, supplying: supplying.id });
    await this.log(actor, 'REQUISITION_CREATED', created.id, { parentRequisitionId: id, supplying: supplying.id, status: 'SUBMITTED' });
    await this.notices.send(actor, created.id, 'SUBMITTED');
    return created;
  }

  /** A1 — duplicar para novo rascunho (opcionalmente com outro ponto fornecedor). */
  async duplicate(actor: AuthContext, id: string, supplyingStockPointId?: string): Promise<{ id: string }> {
    const { viewer, state } = await this.access.load(actor, id);
    assertAction(viewer, state, 'DUPLICATE');
    const created = await this.saver.execute(
      actor,
      {
        requestingStockPointId: state.requestingStockPointId,
        supplyingStockPointId: supplyingStockPointId ?? state.supplyingStockPointId,
        priority: state.priority,
        neededBy: state.neededBy ? state.neededBy.toISOString().slice(0, 10) : undefined,
        justification: state.justification ?? undefined,
        lines: state.lines.map((l) => ({ productId: l.productId, quantity: l.requestedQty, notes: l.notes ?? undefined })),
      },
      undefined,
      id,
    );
    return { id: created.id };
  }

  private async pointPair(organizationId: string, s: RequisitionState): Promise<[PointInfo, PointInfo]> {
    const points = await this.repo.points(organizationId, [s.requestingStockPointId, s.supplyingStockPointId]);
    return [points.find((p) => p.id === s.requestingStockPointId)!, points.find((p) => p.id === s.supplyingStockPointId)!];
  }
}
