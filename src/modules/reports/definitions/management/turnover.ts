import { round } from '../transfers/report-helpers';

export interface TurnoverInput {
  /** Valor das saídas no período */
  consumptionValue: number;
  /** Valor atual do stock (qtd. × preço de custo) */
  currentValue: number;
  /** Valor líquido (entradas − saídas) dos movimentos desde o início do período até agora */
  netSinceStart: number;
  /** Valor líquido dos movimentos depois do fim do período até agora (0 se o período termina hoje) */
  netSinceEnd: number;
  /** Dias do período */
  days: number;
}

export interface TurnoverResult {
  openingValue: number;
  closingValue: number;
  averageValue: number;
  /** Rotação no período = consumo ÷ stock médio (null sem stock médio) */
  turnover: number | null;
  /** Cobertura (dias) = stock médio ÷ consumo médio diário (null sem consumo) */
  coverageDays: number | null;
}

/**
 * Rotação de stock no período. O stock inicial e final são reconstruídos a partir do valor atual, retirando o valor
 * líquido dos movimentos posteriores (todos valorizados ao preço de custo atual — como no relatório Rotação de Stock).
 */
export function turnoverOf(i: TurnoverInput): TurnoverResult {
  const openingValue = Math.max(0, i.currentValue - i.netSinceStart);
  const closingValue = Math.max(0, i.currentValue - i.netSinceEnd);
  const averageValue = (openingValue + closingValue) / 2;
  const turnover = averageValue > 0 ? round(i.consumptionValue / averageValue, 2) : null;
  const daily = i.days > 0 ? i.consumptionValue / i.days : 0;
  const coverageDays = daily > 0 ? round(averageValue / daily, 1) : null;
  return {
    openingValue: round(openingValue, 2),
    closingValue: round(closingValue, 2),
    averageValue: round(averageValue, 2),
    turnover,
    coverageDays,
  };
}

/** Número de dias de um período AAAA-MM-DD inclusivo. */
export function periodDays(from: string, to: string): number {
  const a = Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10));
  const b = Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10));
  return Math.max(0, Math.round((b - a) / 86_400_000) + 1);
}
