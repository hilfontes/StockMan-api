import { StockVisibilitySettings } from '@/shared/domain/stock-visibility';

import { suggestedReplenishment } from '@/modules/stock/domain/stock-status';

/**
 * Regras puras da Reposição (UC-S11 — Reposição, passos 3 a 5). Sem base de dados.
 */

export const ALERT_STATUSES = ['OPEN', 'IN_PROGRESS'] as const;
export type OpenAlertStatus = (typeof ALERT_STATUSES)[number];

export const ALERT_LEVELS = ['LOW', 'OUT'] as const;
export type AlertLevel = (typeof ALERT_LEVELS)[number];

/** Documentos que tratam um alerta (passo 7). */
export type AlertDocumentType = 'TRANSFER' | 'REQUISITION' | 'SUPPLIER_RECEIPT';

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Arredonda para cima à embalagem do produto (passo 4): usa a menor embalagem com fator > 1.
 * Sem embalagens alternativas a quantidade fica como está. Nunca devolve valores negativos.
 */
export function roundUpToPackaging(quantity: number, packagingFactors: number[]): number {
  if (!(quantity > 0)) return 0;
  const factors = packagingFactors.filter((f) => Number.isFinite(f) && f > 1);
  if (!factors.length) return r3(quantity);
  const factor = Math.min(...factors);
  // tolerância para evitar arredondar 12,0000001 para a embalagem seguinte
  return r3(Math.ceil(quantity / factor - 1e-9) * factor);
}

/** Passo 4 — Quantidade Sugerida = Máximo − (Stock + A Receber), arredondada à embalagem. */
export function suggestedQuantity(input: {
  quantity: number;
  incoming: number;
  minStock: number;
  maxStock: number | null;
  packagingFactors: number[];
}): number {
  const raw = suggestedReplenishment({
    quantity: Math.max(input.quantity, 0),
    incoming: input.incoming,
    minStock: input.minStock,
    maxStock: input.maxStock,
  });
  return roundUpToPackaging(raw, input.packagingFactors);
}

/** Dias restantes = disponível / consumo médio diário (mesma regra do UC-S06/UC-S07). */
export function daysLeft(available: number, dailyConsumption: number): number | null {
  if (!(dailyConsumption > 0)) return null;
  return Math.max(available, 0) / dailyConsumption;
}

export interface OriginCandidate extends StockVisibilitySettings {
  stockPointId: string;
  name: string;
  businessUnitId: string;
  businessUnitName: string;
  active: boolean;
  canSendTransfers: boolean;
  /** Stock disponível (físico − reservado). */
  available: number;
  minStock: number;
}

export type SuggestedOrigin =
  | { kind: 'POINT'; id: string; name: string; businessUnitId: string; businessUnitName: string; surplus: number; sameBusinessUnit: boolean }
  | { kind: 'SUPPLIER'; id: string; name: string; businessUnitId: null; businessUnitName: null; surplus: null; sameBusinessUnit: false }
  | { kind: 'NONE'; id: null; name: null; businessUnitId: null; businessUnitName: null; surplus: null; sameBusinessUnit: false };

/**
 * Passo 5 — Origem sugerida: ponto ativo da mesma UN (que possa enviar remessas) com maior
 * excedente (Disponível − Mínimo) > 0; senão o mesmo noutra UN da Organização; senão o
 * fornecedor preferencial do produto. Os candidatos já vêm restritos à Organização.
 */
export function chooseSuggestedOrigin(input: {
  alertPoint: { stockPointId: string; businessUnitId: string };
  candidates: OriginCandidate[];
  preferredSupplier: { id: string; name: string } | null;
}): SuggestedOrigin {
  const eligible = input.candidates
    .filter((c) => c.stockPointId !== input.alertPoint.stockPointId && c.active && c.canSendTransfers)
    .map((c) => ({ ...c, surplus: r3(c.available - c.minStock) }))
    .filter((c) => c.surplus > 0)
    // maior excedente primeiro; desempate estável pelo nome
    .sort((a, b) => b.surplus - a.surplus || a.name.localeCompare(b.name));

  const sameUnit = eligible.find((c) => c.businessUnitId === input.alertPoint.businessUnitId);
  const best = sameUnit ?? eligible[0];
  if (best) {
    return {
      kind: 'POINT',
      id: best.stockPointId,
      name: best.name,
      businessUnitId: best.businessUnitId,
      businessUnitName: best.businessUnitName,
      surplus: best.surplus,
      sameBusinessUnit: best.businessUnitId === input.alertPoint.businessUnitId,
    };
  }
  if (input.preferredSupplier) {
    return {
      kind: 'SUPPLIER',
      id: input.preferredSupplier.id,
      name: input.preferredSupplier.name,
      businessUnitId: null,
      businessUnitName: null,
      surplus: null,
      sameBusinessUnit: false,
    };
  }
  return { kind: 'NONE', id: null, name: null, businessUnitId: null, businessUnitName: null, surplus: null, sameBusinessUnit: false };
}
