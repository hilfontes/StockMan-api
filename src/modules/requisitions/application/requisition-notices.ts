import { Inject, Injectable, Logger } from '@nestjs/common';
import { INotifier, NOTIFIER, NotifyInput } from '@/shared/application/ports/notifier.port';
import { AuthContext } from '@/shared/domain/auth-context';
import { SUPPLIER_ROLES } from '../domain/requisition-policy';
import { IRequisitionRepository, REQUISITION_REPOSITORY } from '../domain/requisition-repository.interface';

export type RequisitionEvent = 'SUBMITTED' | 'FULFILLED' | 'REFUSED';

/**
 * Notificações das requisições (00-visao-geral 5; UC-T09 4, 8, A1): submetida → gestores do
 * ponto fornecedor; atendida/recusada → requisitante. Chamado depois de gravar; nunca falha.
 */
@Injectable()
export class RequisitionNotices {
  private readonly logger = new Logger('RequisitionNotices');

  constructor(
    @Inject(REQUISITION_REPOSITORY) private readonly repo: IRequisitionRepository,
    @Inject(NOTIFIER) private readonly notifier: INotifier,
  ) {}

  async send(actor: AuthContext, id: string, event: RequisitionEvent, opts: { reason?: string; transferNumber?: string } = {}): Promise<void> {
    try {
      const organizationId = actor.organizationId!;
      const r = await this.repo.findState(organizationId, id);
      if (!r) return;
      const points = await this.repo.points(organizationId, [r.requestingStockPointId, r.supplyingStockPointId]);
      const requesting = points.find((p) => p.id === r.requestingStockPointId)?.name ?? '';
      const supplying = points.find((p) => p.id === r.supplyingStockPointId)?.name ?? '';
      const number = r.number ?? 'sem número';
      const base = {
        organizationId,
        actorId: actor.userId,
        link: `/requisicoes/${id}`,
        entity: { type: 'Requisition', id },
        priority: r.priority === 'URGENT' ? 'HIGH' : 'NORMAL',
        details: [
          ['Requisição', number],
          ['Requisitante', requesting],
          ['Fornecedor', supplying],
          ...(r.neededBy ? ([['Necessária até', r.neededBy.toISOString().slice(0, 10).split('-').reverse().join('/')]] as Array<[string, string]>) : []),
        ],
      } satisfies Partial<NotifyInput>;

      if (event === 'SUBMITTED') {
        await this.notifier.notify({
          ...base,
          type: 'REQUISITION_SUBMITTED',
          recipients: { stockPoints: { ids: [r.supplyingStockPointId], roles: SUPPLIER_ROLES } },
          title: `Requisição ${number} de ${requesting}`,
          body: `O ponto ${requesting} requisitou ${r.lines.length} produto(s) ao ponto ${supplying}. Analise e atenda ou recuse.`,
        });
      } else if (event === 'FULFILLED') {
        const partial = r.status === 'PARTIALLY_FULFILLED' || r.balanceOpen;
        await this.notifier.notify({
          ...base,
          type: 'REQUISITION_FULFILLED',
          recipients: { userIds: [r.createdById] },
          title: `Requisição ${number} atendida${partial ? ' parcialmente' : ''}`,
          body: `O ponto ${supplying} atendeu${partial ? ' parcialmente' : ''} a requisição ${number}${opts.transferNumber ? ` com a remessa ${opts.transferNumber}` : ''}. Acompanhe a remessa até à receção.`,
        });
      } else {
        await this.notifier.notify({
          ...base,
          type: 'REQUISITION_REFUSED',
          recipients: { userIds: [r.createdById] },
          title: `Requisição ${number} recusada`,
          body: `O ponto ${supplying} recusou a requisição ${number}.${opts.reason ? ` Motivo: ${opts.reason}` : ''} Pode duplicá-la para outro ponto fornecedor.`,
        });
      }
    } catch (error: unknown) {
      this.logger.error(`Falha ao notificar ${event} da requisição ${id}`, error instanceof Error ? error.stack : String(error));
    }
  }
}
