import { Inject, Injectable } from '@nestjs/common';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { INotifier, NOTIFIER, RECIPIENT_ROLES } from '@/shared/application/ports/notifier.port';
import { IStockPointScope, STOCK_POINT_SCOPE } from '@/shared/application/ports/stock-point-scope.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext } from '@/shared/domain/auth-context';
import { AccessDeniedError, BusinessRuleViolationError, EntityNotFoundError, InvalidDataError } from '@/shared/domain/errors/domain.error';
import { InsufficientStockError } from '@/shared/domain/errors/stock.errors';
import {
  TransferReturnReason,
  canReturnTransfer,
  exceedingLimits,
  isReturnManager,
  lotKey,
  r3,
  stockExcesses,
  transferReturnAutoApproves,
  transferReturnable,
} from '../domain/return-policy';
import { IReturnRepository, RETURN_REPOSITORY, ReturnPoint, ReturnProduct, TransferSource } from '../domain/return-repository.interface';
import { CreateTransferReturnDto } from './return.dtos';
import { ReturnExceedsReceivedError } from './supplier-return.use-cases';

export interface TransferReturnSource {
  transfer: {
    id: string;
    number: string | null;
    status: string;
    type: string;
    receivedAt: Date | null;
    /** Ponto que devolve (destino da remessa original). */
    returning: Pick<ReturnPoint, 'id' | 'code' | 'name' | 'businessUnitId' | 'businessUnitName'>;
    /** Ponto que recebe o retorno (origem da remessa original). */
    receiving: Pick<ReturnPoint, 'id' | 'code' | 'name' | 'businessUnitId' | 'businessUnitName'>;
  };
  /** A UN que devolve dispensa aprovação para "Danificado"/"Enviado por engano". */
  autoApproveReasons: TransferReturnReason[];
  lines: {
    product: ReturnProduct;
    lotNumber: string | null;
    expiryDate: Date | null;
    unitCost: number | null;
    receivedQty: number;
    alreadyReturned: number;
    returnableQty: number;
    /** Stock disponível no ponto que devolve (limitado ao lote, quando existe). */
    available: number;
  }[];
  previousReturns: { id: string; number: string | null; status: string; returnReason: TransferReturnReason | null }[];
}

const pointRef = (p: ReturnPoint) => ({ id: p.id, code: p.code, name: p.name, businessUnitId: p.businessUnitId, businessUnitName: p.businessUnitName });

/** UC-T10 — Retorno ao Ponto de Origem (remessa do tipo Retorno). */
@Injectable()
export class TransferReturnUseCases {
  constructor(
    @Inject(RETURN_REPOSITORY) private readonly repo: IReturnRepository,
    @Inject(STOCK_POINT_SCOPE) private readonly scope: IStockPointScope,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
    @Inject(NOTIFIER) private readonly notifier: INotifier,
  ) {}

  /** Retorno 1 — só o gestor do ponto de destino (que recebeu) pode devolver à origem. */
  private async loadSource(actor: AuthContext, transferId: string): Promise<{ organizationId: string; source: TransferSource }> {
    const organizationId = AccessPolicy.organizationOf(actor);
    const accessible = new Set(await this.scope.resolve(actor));
    const source = await this.repo.transferSource(organizationId, transferId);
    if (!source || (!accessible.has(source.originStockPointId) && !accessible.has(source.destinationStockPointId))) {
      throw new EntityNotFoundError('Remessa', transferId);
    }
    if (!isReturnManager(actor) || !accessible.has(source.destinationStockPointId)) {
      throw new AccessDeniedError('Só o Gestor de Stock ou o Administrador do ponto que recebeu a remessa a pode devolver à origem');
    }
    if (!canReturnTransfer(source)) {
      throw new BusinessRuleViolationError(
        source.type === 'RETURN' ? 'Uma remessa de retorno não pode ser devolvida novamente' : 'Só remessas já recebidas podem ser devolvidas à origem',
        'TRANSFER_NOT_RETURNABLE',
      );
    }
    return { organizationId, source };
  }

  private async points(organizationId: string, source: TransferSource): Promise<{ returning: ReturnPoint; receiving: ReturnPoint }> {
    const [returning, receiving] = await Promise.all([
      this.repo.point(organizationId, source.destinationStockPointId),
      this.repo.point(organizationId, source.originStockPointId),
    ]);
    return { returning: returning!, receiving: receiving! };
  }

  private async returnable(organizationId: string, source: TransferSource) {
    const previous = await this.repo.previousTransferReturns(organizationId, source.id);
    const map = transferReturnable(
      source.received,
      previous.flatMap((p) => p.lines),
    );
    return { map, previous };
  }

  async source(actor: AuthContext, transferId: string): Promise<TransferReturnSource> {
    const { organizationId, source } = await this.loadSource(actor, transferId);
    const [{ returning, receiving }, { map, previous }, products, stock] = await Promise.all([
      this.points(organizationId, source),
      this.returnable(organizationId, source),
      this.repo.products(organizationId, source.received.map((r) => r.productId)),
      this.repo.stockAt(source.destinationStockPointId, source.received.map((r) => r.productId)),
    ]);
    const productMap = new Map(products.map((p) => [p.id, p]));
    // Uma linha por produto/lote recebido (agrega linhas repetidas).
    const units = new Map<string, TransferSource['received'][number]>();
    for (const r of source.received) {
      const k = lotKey(r.productId, r.lotNumber);
      const cur = units.get(k);
      if (cur) cur.receivedQty = r3(cur.receivedQty + r.receivedQty);
      else units.set(k, { ...r });
    }
    return {
      transfer: {
        id: source.id,
        number: source.number,
        status: source.status,
        type: source.type,
        receivedAt: source.receivedAt,
        returning: pointRef(returning),
        receiving: pointRef(receiving),
      },
      autoApproveReasons: returning.returnAutoApproveTransfers ? ['DAMAGED', 'WRONG_SHIPMENT'] : [],
      lines: [...units.entries()].map(([k, u]) => {
        const b = stock.balances.get(u.productId) ?? { quantity: 0, reserved: 0 };
        let available = Math.max(r3(b.quantity - b.reserved), 0);
        if (u.lotNumber) {
          const lot = (stock.lots.get(u.productId) ?? []).find((l) => l.lotNumber === u.lotNumber);
          available = Math.min(available, lot?.quantity ?? 0);
        }
        const returnableQty = map.get(k) ?? 0;
        return {
          product: productMap.get(u.productId)!,
          lotNumber: u.lotNumber,
          expiryDate: u.expiryDate,
          unitCost: u.unitCost,
          receivedQty: u.receivedQty,
          alreadyReturned: r3(u.receivedQty - returnableQty),
          returnableQty,
          available,
        };
      }),
      previousReturns: previous.map((p) => ({ id: p.id, number: p.number, status: p.status, returnReason: p.returnReason })),
    };
  }

  /** Retorno 2–3 — cria a remessa do tipo Retorno (aprovada de imediato ou submetida). */
  async create(actor: AuthContext, dto: CreateTransferReturnDto): Promise<{ id: string; number: string; status: 'APPROVED' | 'SUBMITTED' }> {
    const { organizationId, source } = await this.loadSource(actor, dto.transferId);
    const { returning, receiving } = await this.points(organizationId, source);
    if (!returning.active || !returning.businessUnitActive) throw new InvalidDataError(`O ponto "${returning.name}" não está ativo`);
    if (!receiving.active || !receiving.businessUnitActive) throw new InvalidDataError(`O ponto de origem "${receiving.name}" já não está ativo`);

    const products = new Map((await this.repo.products(organizationId, dto.lines.map((l) => l.productId))).map((p) => [p.id, p]));
    const seen = new Set<string>();
    const lines = dto.lines.map((l) => {
      const p = products.get(l.productId);
      if (!p) throw new EntityNotFoundError('Produto', l.productId);
      const lotNumber = p.tracksExpiry ? l.lotNumber?.trim() || null : null;
      const k = lotKey(p.id, lotNumber);
      if (seen.has(k)) throw new InvalidDataError(`"${p.name}"${lotNumber ? ` (lote ${lotNumber})` : ''} está repetido`);
      seen.add(k);
      return { productId: p.id, lotNumber, quantity: r3(l.quantity), name: p.name };
    });

    // Critério "Limite de quantidade": não devolve mais do que o recebido (menos retornos anteriores).
    const { map } = await this.returnable(organizationId, source);
    for (const l of lines) {
      if (!map.has(lotKey(l.productId, l.lotNumber))) {
        throw new InvalidDataError(`"${l.name}"${l.lotNumber ? ` (lote ${l.lotNumber})` : ''} não foi recebido na remessa ${source.number ?? ''}`, 'PRODUCT_NOT_IN_TRANSFER');
      }
    }
    const excess = exceedingLimits(
      lines.map((l) => ({ key: lotKey(l.productId, l.lotNumber), quantity: l.quantity })),
      map,
    );
    if (excess.length) {
      const items = excess.map((e) => {
        const l = lines.find((x) => lotKey(x.productId, x.lotNumber) === e.key)!;
        return { productId: l.productId, product: l.name, lotNumber: l.lotNumber, requested: e.requested, returnable: e.returnable };
      });
      throw new ReturnExceedsReceivedError(
        `Não pode devolver mais do que o recebido na remessa ${source.number ?? ''}. ${items.map((i) => `"${i.product}"${i.lotNumber ? ` (lote ${i.lotNumber})` : ''}: máximo ${i.returnable}`).join('; ')}`,
        items,
      );
    }

    // Critério "Stock não negativo": disponível no ponto que devolve (e quantidade do lote).
    const stock = await this.repo.stockAt(returning.id, lines.map((l) => l.productId));
    const lotQty = new Map<string, number>();
    for (const [productId, lots] of stock.lots) for (const lot of lots) lotQty.set(lotKey(productId, lot.lotNumber), lot.quantity);
    const shortfalls = stockExcesses(lines, stock.balances, lotQty);
    if (shortfalls.length) {
      throw new InsufficientStockError(
        shortfalls.map((s) => ({ stockPointId: returning.id, productId: s.productId, requested: s.requested, available: s.available, lotNumber: s.lotNumber ?? undefined })),
      );
    }

    const autoApprove = transferReturnAutoApproves(dto.reason, returning.returnAutoApproveTransfers);
    const userNotes = dto.notes?.trim();
    const result = await this.repo.createTransferReturn({
      organizationId,
      source,
      returning,
      receiving,
      actorId: actor.userId,
      reason: dto.reason,
      notes: [`Retorno da remessa ${source.number ?? ''}`.trim(), userNotes].filter(Boolean).join(': '),
      autoApprove,
      lines: lines.map(({ productId, lotNumber, quantity }) => ({ productId, lotNumber, quantity })),
    });
    await this.audit.record({
      organizationId,
      userId: actor.userId,
      action: 'TRANSFER_RETURN_CREATED',
      entityType: 'Transfer',
      entityId: result.id,
      after: { number: result.number, status: result.status, parentTransferId: source.id, reason: dto.reason, lines: lines.length },
    });
    // UC-T10 Retorno 3 — segue o ciclo normal da remessa: aprovadores (submetida) ou operadores (aprovada).
    const submitted = result.status === 'SUBMITTED';
    await this.notifier.notify({
      organizationId,
      actorId: actor.userId,
      type: submitted ? 'TRANSFER_SUBMITTED' : 'TRANSFER_APPROVED',
      recipients: { stockPoints: { ids: [returning.id], roles: submitted ? RECIPIENT_ROLES.APPROVERS : RECIPIENT_ROLES.OPERATORS } },
      title: submitted ? `Remessa de retorno ${result.number} a aguardar aprovação` : `Remessa de retorno ${result.number} aprovada — preparar expedição`,
      body: `Retorno de ${returning.name} para ${receiving.name} (remessa ${source.number ?? ''}), criado por ${actor.name}.`,
      link: `/remessas/${result.id}`,
      entity: { type: 'Transfer', id: result.id },
      details: [['Remessa', result.number], ['Origem', returning.name], ['Destino', receiving.name]],
    });
    return result;
  }
}
