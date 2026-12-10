import { reconcileLine } from '@/modules/inventories/domain/inventory-policy';
import { pct, round } from '../transfers/report-helpers';

/**
 * Estados de inventário considerados nos relatórios: só os regularizados (diferenças aplicadas ao stock) ou,
 * opcionalmente, também os apurados ainda por regularizar (Em Revisão / Aguarda Aprovação).
 */
export function inventoryStatuses(includePending: boolean): string[] {
  return includePending ? ['REGULARIZED', 'REVIEW', 'PENDING_APPROVAL'] : ['REGULARIZED'];
}

export interface CountedLine {
  systemQty: number;
  countedQty: number;
  unitCost: number;
  /** Tolerância (%) da UN do ponto */
  tolerancePct: number;
}

/**
 * Linha "sem diferença": quantidade contada = quantidade do sistema; com useTolerance, também as linhas cuja
 * diferença percentual está dentro da tolerância da UN (mesma regra de destaque do apuramento — UC-S08 passo 7).
 */
export function isAccurateLine(line: CountedLine, useTolerance: boolean): boolean {
  const r = reconcileLine(line, line.tolerancePct);
  return useTolerance ? !r.flagged : r.diffQty === 0;
}

export interface AccuracyTotals {
  lines: number;
  accurate: number;
  withDifference: number;
  /** % de linhas sem diferença */
  accuracyPct: number | null;
  /** Valor do sistema (Σ qtd. sistema × custo) */
  systemValue: number;
  /** Σ |diferença em valor| */
  absDifferenceValue: number;
  /** Exatidão em valor = 1 − Σ|dif. valor| ÷ valor do sistema (mín. 0) */
  valueAccuracyPct: number | null;
}

export function accuracyOf(lines: CountedLine[], useTolerance: boolean): AccuracyTotals {
  let accurate = 0;
  let systemValue = 0;
  let absDifferenceValue = 0;
  for (const l of lines) {
    if (isAccurateLine(l, useTolerance)) accurate += 1;
    systemValue += Math.max(l.systemQty, 0) * l.unitCost;
    absDifferenceValue += Math.abs(reconcileLine(l, l.tolerancePct).diffValue);
  }
  const valueAccuracy = systemValue > 0 ? round(Math.max(0, 1 - absDifferenceValue / systemValue) * 100, 1) : null;
  return {
    lines: lines.length,
    accurate,
    withDifference: lines.length - accurate,
    accuracyPct: pct(accurate, lines.length),
    systemValue: round(systemValue, 2),
    absDifferenceValue: round(absDifferenceValue, 2),
    valueAccuracyPct: valueAccuracy,
  };
}
