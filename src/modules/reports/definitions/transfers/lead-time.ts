import { hoursBetween, round } from './report-helpers';

/** Etapas do ciclo de vida medidas no relatório "Tempo de Tramitação". */
export const LEAD_TIME_STAGES = ['creationToSubmission', 'submissionToApproval', 'approvalToShipping', 'shippingToReceipt', 'total'] as const;
export type LeadTimeStage = (typeof LEAD_TIME_STAGES)[number];

export const LEAD_TIME_STAGE_LABEL: Record<LeadTimeStage, string> = {
  creationToSubmission: 'Criação → Submissão',
  submissionToApproval: 'Submissão → Aprovação',
  approvalToShipping: 'Aprovação → Expedição',
  shippingToReceipt: 'Expedição → Receção',
  total: 'Total (Criação → Receção)',
};

export interface TransferTimes {
  createdAt: Date;
  submittedAt: Date | null;
  approvedAt: Date | null;
  /** Aceitação pelo destino (remessas entre UN) — conclui a aprovação */
  destinationApprovedAt: Date | null;
  shippedAt: Date | null;
  receivedAt: Date | null;
}

/**
 * Duração (horas) de cada etapa de uma remessa; null quando a etapa não se aplica ou ainda não ocorreu.
 * A aprovação conta como concluída na aceitação do destino, quando existe (UC-T03 A3), senão na aprovação da origem.
 */
export function stageDurations(t: TransferTimes): Record<LeadTimeStage, number | null> {
  const approvalDone = t.destinationApprovedAt ?? t.approvedAt;
  return {
    creationToSubmission: hoursBetween(t.createdAt, t.submittedAt),
    submissionToApproval: hoursBetween(t.submittedAt, approvalDone),
    approvalToShipping: hoursBetween(approvalDone, t.shippedAt),
    shippingToReceipt: hoursBetween(t.shippedAt, t.receivedAt),
    total: hoursBetween(t.createdAt, t.receivedAt),
  };
}

/** Acumulador de médias por etapa: cada etapa é a média das remessas em que essa etapa existe. */
export class LeadTimeAccumulator {
  readonly sums = Object.fromEntries(LEAD_TIME_STAGES.map((s) => [s, 0])) as Record<LeadTimeStage, number>;
  readonly counts = Object.fromEntries(LEAD_TIME_STAGES.map((s) => [s, 0])) as Record<LeadTimeStage, number>;
  transfers = 0;

  add(t: TransferTimes): void {
    this.addDurations(stageDurations(t));
  }

  addDurations(d: Record<LeadTimeStage, number | null>): void {
    this.transfers += 1;
    for (const s of LEAD_TIME_STAGES) {
      const v = d[s];
      if (v !== null) {
        this.sums[s] += v;
        this.counts[s] += 1;
      }
    }
  }

  /** Média por etapa na unidade pedida (horas ou dias), arredondada a 1 casa (2 em dias). */
  averages(unit: 'HOURS' | 'DAYS' = 'HOURS'): Record<LeadTimeStage, number | null> {
    const div = unit === 'DAYS' ? 24 : 1;
    const decimals = unit === 'DAYS' ? 2 : 1;
    return Object.fromEntries(
      LEAD_TIME_STAGES.map((s) => [s, this.counts[s] ? round(this.sums[s] / this.counts[s] / div, decimals) : null]),
    ) as Record<LeadTimeStage, number | null>;
  }
}
