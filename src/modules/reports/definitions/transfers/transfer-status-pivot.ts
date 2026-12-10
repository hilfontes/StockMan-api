import { TRANSFER_STATUS_LABEL, TRANSFER_STATUS_ORDER, round } from './report-helpers';

export interface StatusAggregate {
  /** Chave do grupo (ponto, mês…) */
  key: string;
  label: string;
  status: string;
  count: number;
  lines: number;
  quantity: number;
  value: number;
}

export interface StatusPivotRow {
  key: string;
  label: string;
  count: number;
  value: number;
  /** contagem por estado: status_<ESTADO> */
  [status: `status_${string}`]: number;
}

/** Estados presentes (pela ordem do ciclo de vida) */
export function presentStatuses(rows: Pick<StatusAggregate, 'status' | 'count'>[]): string[] {
  const present = new Set(rows.filter((r) => r.count > 0).map((r) => r.status));
  const known = TRANSFER_STATUS_ORDER.filter((s) => present.has(s)) as string[];
  const unknown = [...present].filter((s) => !(TRANSFER_STATUS_ORDER as readonly string[]).includes(s)).sort();
  return [...known, ...unknown];
}

/**
 * Tabela cruzada grupo × estado: uma linha por grupo com a contagem por estado (colunas status_<ESTADO>),
 * o total de remessas e o valor. Mantém a ordem de entrada dos grupos.
 */
export function pivotByStatus(rows: StatusAggregate[]): { statuses: string[]; rows: StatusPivotRow[] } {
  const statuses = presentStatuses(rows);
  const byKey = new Map<string, StatusPivotRow>();
  for (const r of rows) {
    let row = byKey.get(r.key);
    if (!row) {
      row = { key: r.key, label: r.label, count: 0, value: 0 } as StatusPivotRow;
      for (const s of statuses) row[`status_${s}`] = 0;
      byKey.set(r.key, row);
    }
    row[`status_${r.status}`] = (row[`status_${r.status}`] ?? 0) + r.count;
    row.count += r.count;
    row.value = round(row.value + r.value, 2);
  }
  return { statuses, rows: [...byKey.values()] };
}

export function statusLabel(status: string): string {
  return TRANSFER_STATUS_LABEL[status] ?? status;
}
