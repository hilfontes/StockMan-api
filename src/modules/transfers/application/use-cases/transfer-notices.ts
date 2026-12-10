import { Inject, Injectable, Logger } from '@nestjs/common';
import { INotifier, NOTIFIER, NotifyInput, RECIPIENT_ROLES } from '@/shared/application/ports/notifier.port';
import { AuthContext, Role } from '@/shared/domain/auth-context';
import { ITransferRepository, TRANSFER_REPOSITORY } from '../../domain/transfer-repository.interface';
import { TransferStatus } from '../../domain/transfer-policy';

export type TransferEvent = 'SUBMITTED' | 'APPROVED' | 'ACCEPTED' | 'REJECTED' | 'DECLINED' | 'CANCELLED' | 'SHIPPED' | 'RECEIVED' | 'REFUSED';

/**
 * Notificações do fluxo de remessas (00-visao-geral 5; UC-T02 7, UC-T03 6.3/A1/A3, UC-T04 7.6,
 * UC-T05 8.5, UC-T06 1, UC-T07 5). Chamado depois da operação estar gravada; nunca falha.
 */
@Injectable()
export class TransferNotices {
  private readonly logger = new Logger('TransferNotices');

  constructor(
    @Inject(TRANSFER_REPOSITORY) private readonly transfers: ITransferRepository,
    @Inject(NOTIFIER) private readonly notifier: INotifier,
  ) {}

  async send(actor: AuthContext, id: string, event: TransferEvent, opts: { reason?: string; previousStatus?: TransferStatus } = {}): Promise<void> {
    try {
      const organizationId = actor.organizationId!;
      const h = await this.transfers.findHeader(organizationId, id);
      if (!h) return;
      const points = await this.transfers.points(organizationId, [h.originStockPointId, h.destinationStockPointId]);
      const origin = points.find((p) => p.id === h.originStockPointId)?.name ?? '';
      const destination = points.find((p) => p.id === h.destinationStockPointId)?.name ?? '';
      const number = h.number ?? 'sem número';
      const route = `${origin} → ${destination}`;
      const interUnit = h.originBusinessUnitId !== h.destinationBusinessUnitId;
      const reason = opts.reason ? ` Motivo: ${opts.reason}` : '';
      const base = {
        organizationId,
        actorId: actor.userId,
        link: `/remessas/${id}`,
        entity: { type: 'Transfer', id },
        priority: h.priority === 'URGENT' ? 'HIGH' : 'NORMAL',
        details: [
          ['Remessa', number],
          ['Origem', origin],
          ['Destino', destination],
          ['Prioridade', h.priority === 'URGENT' ? 'Urgente' : 'Normal'],
        ],
      } satisfies Partial<NotifyInput>;
      const creator = { userIds: [h.createdById] };
      const at = (ids: string[], roles: readonly Role[]) => ({ ids, roles });
      const notify = (input: Pick<NotifyInput, 'type' | 'recipients' | 'title' | 'body'>) => this.notifier.notify({ ...base, ...input });

      switch (event) {
        case 'SUBMITTED':
          // Aprovação automática (regra 2.1) segue como aprovada.
          if (h.status === 'APPROVED') return this.send(actor, id, 'APPROVED', opts);
          await notify({
            type: 'TRANSFER_SUBMITTED',
            recipients: { stockPoints: at(interUnit ? [h.originStockPointId, h.destinationStockPointId] : [h.originStockPointId], RECIPIENT_ROLES.APPROVERS) },
            title: `Remessa ${number} a aguardar aprovação`,
            body: `Foi submetida a remessa ${number} (${route}) por ${actor.name}.${interUnit ? ' Remessa entre UN: requer aprovação da origem e aceitação do destino.' : ''}`,
          });
          return;
        case 'APPROVED':
          if (h.status === 'AWAITING_DESTINATION') {
            await notify({
              type: 'TRANSFER_AWAITING_ACCEPTANCE',
              recipients: { stockPoints: at([h.destinationStockPointId], RECIPIENT_ROLES.APPROVERS) },
              title: `Remessa ${number} a aguardar aceitação do destino`,
              body: `A origem aprovou a remessa ${number} (${route}). Aceite ou recuse a receção no ponto ${destination}.`,
            });
            await notify({
              type: 'TRANSFER_APPROVED',
              recipients: creator,
              title: `Remessa ${number} aprovada pela origem`,
              body: `A remessa ${number} (${route}) foi aprovada pela origem e aguarda a aceitação do destino.`,
            });
            return;
          }
          return this.approvedForShipping(notify, h.createdById, h.originStockPointId, number, route);
        case 'ACCEPTED':
          return this.approvedForShipping(notify, h.createdById, h.originStockPointId, number, route);
        case 'REJECTED':
          await notify({
            type: 'TRANSFER_REJECTED',
            recipients: creator,
            title: `Remessa ${number} rejeitada`,
            body: `A remessa ${number} (${route}) foi rejeitada por ${actor.name}.${reason} Pode duplicá-la para corrigir e submeter de novo.`,
          });
          return;
        case 'DECLINED':
          await notify({
            type: 'TRANSFER_REJECTED',
            recipients: { ...creator, stockPoints: at([h.originStockPointId], RECIPIENT_ROLES.MANAGERS) },
            title: `Remessa ${number} recusada pelo destino`,
            body: `O destino (${destination}) recusou a remessa ${number}; a reserva na origem foi libertada.${reason}`,
          });
          return;
        case 'CANCELLED': {
          // UC-T07 5 — criador, aprovadores e o destino se já tinha sido notificado.
          const destinationNotified =
            opts.previousStatus === 'AWAITING_DESTINATION' || (interUnit && opts.previousStatus === 'SUBMITTED') || opts.previousStatus === 'APPROVED';
          if (opts.previousStatus === 'DRAFT') return;
          await notify({
            type: 'TRANSFER_CANCELLED',
            recipients: {
              ...creator,
              stockPoints: at(destinationNotified ? [h.originStockPointId, h.destinationStockPointId] : [h.originStockPointId], RECIPIENT_ROLES.MANAGERS),
            },
            title: `Remessa ${number} cancelada`,
            body: `A remessa ${number} (${route}) foi cancelada por ${actor.name}; as reservas foram libertadas.${reason}`,
          });
          return;
        }
        case 'SHIPPED':
          await notify({
            type: 'TRANSFER_SHIPPED',
            recipients: { stockPoints: at([h.destinationStockPointId], RECIPIENT_ROLES.OPERATORS) },
            title: `Remessa ${number} expedida para ${destination}`,
            body: `A remessa ${number} saiu de ${origin} e está em trânsito. Prepare a receção no ponto ${destination}.`,
          });
          return;
        case 'RECEIVED': {
          const withDiscrepancies = h.status === 'RECEIVED_WITH_DISCREPANCIES';
          await notify({
            type: 'TRANSFER_RECEIVED',
            recipients: { ...creator, stockPoints: at([h.originStockPointId], RECIPIENT_ROLES.MANAGERS) },
            title: `Remessa ${number} recebida${withDiscrepancies ? ' com divergências' : ''}`,
            body: `A remessa ${number} (${route}) foi recebida por ${actor.name}${withDiscrepancies ? ' com faltas, sobras ou danos por tratar.' : ' sem divergências.'}`,
          });
          if (withDiscrepancies) {
            await notify({
              type: 'TRANSFER_DISCREPANCY',
              recipients: { stockPoints: at([h.originStockPointId, h.destinationStockPointId], RECIPIENT_ROLES.MANAGERS) },
              title: `Divergências na remessa ${number}`,
              body: `A receção da remessa ${number} (${route}) registou divergências. Trate-as em Remessas > Com Divergências.`,
            });
          }
          return;
        }
        case 'REFUSED':
          await notify({
            type: 'TRANSFER_REJECTED',
            recipients: { ...creator, stockPoints: at([h.originStockPointId], RECIPIENT_ROLES.MANAGERS) },
            title: `Remessa ${number} recusada na receção`,
            body: `O ponto ${destination} recusou a remessa ${number}; foi criada uma remessa de retorno para ${origin}.${reason}`,
          });
          return;
      }
    } catch (error: unknown) {
      this.logger.error(`Falha ao notificar ${event} da remessa ${id}`, error instanceof Error ? error.stack : String(error));
    }
  }

  /** UC-T03 6.3 — criador e operadores da origem (preparar a expedição). */
  private async approvedForShipping(
    notify: (input: Pick<NotifyInput, 'type' | 'recipients' | 'title' | 'body'>) => Promise<void>,
    createdById: string,
    originStockPointId: string,
    number: string,
    route: string,
  ): Promise<void> {
    await notify({
      type: 'TRANSFER_APPROVED',
      recipients: { userIds: [createdById], stockPoints: { ids: [originStockPointId], roles: RECIPIENT_ROLES.OPERATORS } },
      title: `Remessa ${number} aprovada — preparar expedição`,
      body: `A remessa ${number} (${route}) foi aprovada e o stock está reservado. Prepare e confirme a expedição.`,
    });
  }
}
