/**
 * Regras de calendário das tarefas agendadas (resumos diários/semanais). Sem base de dados.
 * As tarefas correm no fuso horário da aplicação (APP_TIMEZONE, por omissão Africa/Luanda).
 */

function zonedParts(now: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute'), second: get('second') };
}

/** Data local (AAAA-MM-DD) no fuso indicado — chave de idempotência dos resumos diários. */
export function localDateKey(now: Date, timeZone: string): string {
  const p = zonedParts(now, timeZone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** Hora local (0–23) no fuso indicado. */
export function localHour(now: Date, timeZone: string): number {
  return zonedParts(now, timeZone).hour;
}

/** Dia da semana local (0 = segunda … 6 = domingo). */
export function localWeekday(now: Date, timeZone: string): number {
  const [y, m, d] = localDateKey(now, timeZone).split('-').map(Number) as [number, number, number];
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
}

/**
 * Uma tarefa diária "às HH:00" corre na primeira verificação horária a partir dessa hora
 * (recupera se o servidor esteve parado às HH:00); a idempotência por dia evita repetições.
 */
export function isDue(now: Date, timeZone: string, hour: number, weekday?: number): boolean {
  if (weekday !== undefined && localWeekday(now, timeZone) !== weekday) return false;
  return localHour(now, timeZone) >= hour;
}

/** Instante em que começou o dia local de `now` no fuso indicado. */
export function startOfLocalDay(now: Date, timeZone: string): Date {
  const p = zonedParts(now, timeZone);
  const wallAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const offset = wallAsUtc - Math.floor(now.getTime() / 1000) * 1000;
  return new Date(Date.UTC(p.year, p.month - 1, p.day) - offset);
}

/** Chave da semana (data local da segunda-feira) — idempotência do resumo semanal. */
export function localWeekKey(now: Date, timeZone: string): string {
  const [y, m, d] = localDateKey(now, timeZone).split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  date.setUTCDate(date.getUTCDate() - localWeekday(now, timeZone));
  return date.toISOString().slice(0, 10);
}

/** Agrupa linhas por utilizador (um email por destinatário). */
export function groupByUser<T>(rows: readonly T[], usersOf: (row: T) => readonly string[]): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    for (const userId of new Set(usersOf(row))) {
      const list = map.get(userId) ?? [];
      list.push(row);
      map.set(userId, list);
    }
  }
  return map;
}

/** "1 produto" / "3 produtos" */
export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}
