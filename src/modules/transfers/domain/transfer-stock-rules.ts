/**
 * Regras de stock puras da tramitação: FEFO (regra 4.6), divergências (UC-T05 5) e
 * efeitos de cada resolução (UC-T06 3).
 */

export interface LotStock {
  lotNumber: string;
  expiryDate: Date;
  quantity: number;
}

export interface LotAllocation {
  lotNumber: string;
  expiryDate: Date;
  quantity: number;
}

const EPS = 1e-9;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

export function isExpired(expiryDate: Date, today = new Date()): boolean {
  const t = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  return expiryDate.getTime() < t.getTime();
}

/** Sugestão FEFO: primeiro a expirar, primeiro a sair; lotes expirados nunca são usados. */
export function allocateFefo(
  lots: LotStock[],
  quantity: number,
  today = new Date(),
): { allocations: LotAllocation[]; shortfall: number } {
  const candidates = lots
    .filter((l) => l.quantity > EPS && !isExpired(l.expiryDate, today))
    .sort((a, b) => a.expiryDate.getTime() - b.expiryDate.getTime() || a.lotNumber.localeCompare(b.lotNumber));
  const allocations: LotAllocation[] = [];
  let remaining = quantity;
  for (const lot of candidates) {
    if (remaining <= EPS) break;
    const take = r3(Math.min(lot.quantity, remaining));
    allocations.push({ lotNumber: lot.lotNumber, expiryDate: lot.expiryDate, quantity: take });
    remaining = r3(remaining - take);
  }
  return { allocations, shortfall: Math.max(remaining, 0) };
}

export type DiscrepancyType = 'SHORTAGE' | 'SURPLUS' | 'DAMAGE';

export interface ReceivedRow {
  lineId: string;
  productId: string;
  lotNumber: string | null;
  expiryDate: Date | null;
  shipped: number;
  received: number;
  damaged: number;
}

export interface ReceiptOutcome {
  /** Quantidade que entra no stock do destino na confirmação (UC-T05 8.1). */
  entered: number;
  discrepancies: { type: DiscrepancyType; quantity: number }[];
}

/**
 * Conferência de uma linha/lote: entra em stock apenas o conforme até ao expedido; o dano,
 * a falta e a sobra ficam como divergências para tratar (UC-T05 5, A2, A3).
 */
export function receiptOutcome(row: Pick<ReceivedRow, 'shipped' | 'received' | 'damaged'>): ReceiptOutcome {
  const { shipped, received, damaged } = row;
  const entered = r3(Math.min(received, Math.max(shipped - damaged, 0)));
  const discrepancies: ReceiptOutcome['discrepancies'] = [];
  if (damaged > EPS) discrepancies.push({ type: 'DAMAGE', quantity: r3(damaged) });
  const shortage = r3(shipped - received - damaged);
  if (shortage > EPS) discrepancies.push({ type: 'SHORTAGE', quantity: shortage });
  const surplus = r3(received + damaged - shipped);
  if (surplus > EPS) discrepancies.push({ type: 'SURPLUS', quantity: Math.min(surplus, r3(received - entered)) });
  return { entered, discrepancies: discrepancies.filter((d) => d.quantity > EPS) };
}

export type DiscrepancyResolution =
  | 'FOUND_AT_ORIGIN'
  | 'COMPLEMENTARY_SHIPMENT'
  | 'TRANSIT_LOSS'
  | 'ORIGIN_ERROR_CONFIRMED'
  | 'RETURN_TO_ORIGIN'
  | 'ACCEPT_AS_ENTRY'
  | 'WRITE_OFF'
  | 'ACCEPT_DAMAGED';

export const RESOLUTIONS_BY_TYPE: Record<DiscrepancyType, readonly DiscrepancyResolution[]> = {
  SHORTAGE: ['FOUND_AT_ORIGIN', 'COMPLEMENTARY_SHIPMENT', 'TRANSIT_LOSS'],
  SURPLUS: ['ORIGIN_ERROR_CONFIRMED', 'RETURN_TO_ORIGIN', 'ACCEPT_AS_ENTRY'],
  DAMAGE: ['WRITE_OFF', 'RETURN_TO_ORIGIN', 'ACCEPT_DAMAGED'],
};

export interface ResolutionEffects {
  /** Entrada na origem (a quantidade nunca saiu fisicamente ou regressa). */
  originIn: boolean;
  /** Saída adicional na origem (sobra confirmada pela origem). */
  originOut: boolean;
  /** Entrada no destino. */
  destinationIn: boolean;
  /** Nova remessa Aprovada origem → destino com a quantidade (e reserva). */
  complementaryTransfer: boolean;
  /** Remessa de Retorno destino → origem, já em trânsito. */
  returnTransfer: boolean;
  /** Exige indicação do responsável (perdas em trânsito). */
  requiresResponsible: boolean;
}

const NONE: ResolutionEffects = {
  originIn: false,
  originOut: false,
  destinationIn: false,
  complementaryTransfer: false,
  returnTransfer: false,
  requiresResponsible: false,
};

/**
 * Efeito de cada resolução no stock dos dois pontos. Na confirmação da receção a origem já
 * registou a saída do expedido e o destino só deu entrada do conforme até ao expedido.
 *  - Falta "encontrado na origem": a mercadoria nunca saiu → entrada (estorno) na origem.
 *  - Falta "envio complementar": regressa à origem e segue numa nova remessa aprovada.
 *  - Falta "perda em trânsito": sem movimento (já saiu da origem); fica o responsável.
 *  - Sobra "erro de expedição": saída adicional na origem e entrada no destino.
 *  - Sobra "devolver à origem": a mercadoria nunca saiu do stock contabilístico da origem → sem movimento.
 *  - Sobra "aceitar como entrada": entrada no destino.
 *  - Dano "abater": nunca entrou no destino → sem movimento, fica registado.
 *  - Dano "devolver à origem": remessa de retorno em trânsito; a origem dá entrada ao receber.
 *  - Dano "aceitar": entrada no destino.
 */
export function resolutionEffects(type: DiscrepancyType, resolution: DiscrepancyResolution): ResolutionEffects {
  if (!RESOLUTIONS_BY_TYPE[type].includes(resolution)) {
    throw new Error(`Resolução ${resolution} não se aplica a ${type}`);
  }
  switch (resolution) {
    case 'FOUND_AT_ORIGIN':
      return { ...NONE, originIn: true };
    case 'COMPLEMENTARY_SHIPMENT':
      return { ...NONE, originIn: true, complementaryTransfer: true };
    case 'TRANSIT_LOSS':
      return { ...NONE, requiresResponsible: true };
    case 'ORIGIN_ERROR_CONFIRMED':
      return { ...NONE, originOut: true, destinationIn: true };
    case 'RETURN_TO_ORIGIN':
      return type === 'DAMAGE' ? { ...NONE, returnTransfer: true } : { ...NONE };
    case 'ACCEPT_AS_ENTRY':
    case 'ACCEPT_DAMAGED':
      return { ...NONE, destinationIn: true };
    case 'WRITE_OFF':
      return { ...NONE };
  }
}

/** Divide uma linha expedida em quantidade expedida e saldo para nova remessa (UC-T04 A1). */
export function shipmentRemainder(approved: number, shipped: number): number {
  return r3(Math.max(approved - shipped, 0));
}
