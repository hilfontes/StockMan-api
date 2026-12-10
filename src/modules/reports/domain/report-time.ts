/**
 * Datas dos relatórios e agendamentos no fuso da aplicação (APP_TIMEZONE, ex.: Africa/Luanda).
 * Funções puras (sem base de dados), testadas em report-time.spec.ts.
 */
const DAY_MS = 24 * 3600 * 1000;
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** 1 = segunda … 7 = domingo */
  weekday: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

const WEEKDAYS: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

export function zonedParts(date: Date, timeZone: string): ZonedParts {
  const parts = Object.fromEntries(formatter(timeZone).formatToParts(date).map((p) => [p.type, p.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: WEEKDAYS[parts.weekday] ?? 1,
  };
}

/** Diferença (ms) entre a hora local do fuso e UTC no instante indicado. */
function offsetMs(date: Date, timeZone: string): number {
  const p = zonedParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** Instante UTC correspondente a uma hora local (ano, mês 1–12, dia, hora) no fuso indicado. */
export function zonedTimeToUtc(year: number, month: number, day: number, hour: number, timeZone: string): Date {
  const guess = Date.UTC(year, month - 1, day, hour);
  let instant = guess - offsetMs(new Date(guess), timeZone);
  // segunda passagem: mudança de hora (DST) entre a estimativa e o instante real
  instant = guess - offsetMs(new Date(instant), timeZone);
  return new Date(instant);
}

export function isIsoDay(value: string): boolean {
  const m = ISO_DAY.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === value;
}

function splitDay(value: string): [number, number, number] {
  const m = ISO_DAY.exec(value);
  if (!m) throw new Error(`Data inválida: ${value}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** AAAA-MM-DD de hoje no fuso. */
export function todayIn(timeZone: string, now = new Date()): string {
  const p = zonedParts(now, timeZone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** Soma dias a uma data AAAA-MM-DD. */
export function addDays(day: string, days: number): string {
  const [y, m, d] = splitDay(day);
  return new Date(Date.UTC(y, m - 1, d) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Número de dias entre duas datas AAAA-MM-DD (to − from). */
export function daysBetween(from: string, to: string): number {
  const [y1, m1, d1] = splitDay(from);
  const [y2, m2, d2] = splitDay(to);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / DAY_MS);
}

/** Início (00:00 local) do dia, como instante UTC. */
export function startOfDay(day: string, timeZone: string): Date {
  const [y, m, d] = splitDay(day);
  return zonedTimeToUtc(y, m, d, 0, timeZone);
}

/** Fim exclusivo do dia (00:00 local do dia seguinte), como instante UTC. */
export function endOfDay(day: string, timeZone: string): Date {
  return startOfDay(addDays(day, 1), timeZone);
}

/** Intervalo [start, end[ de um período AAAA-MM-DD (ambos os dias inclusivos). */
export function periodRange(from: string, to: string, timeZone: string): { start: Date; end: Date } {
  return { start: startOfDay(from, timeZone), end: endOfDay(to, timeZone) };
}

// ─── Agendamentos (UC-S12 A1) ────────────────────────────────────────────────

export type ScheduleFrequency = 'DAILY' | 'WEEKLY' | 'MONTHLY';

export interface ScheduleTiming {
  frequency: ScheduleFrequency;
  /** 0–23, hora local */
  hour: number;
  /** 1 = segunda … 7 = domingo (WEEKLY) */
  dayOfWeek?: number | null;
  /** 1–28 (MONTHLY) */
  dayOfMonth?: number | null;
}

/**
 * Próxima execução estritamente depois de `after`, à hora certa (hh:00) no fuso indicado:
 * diária, semanal (dia da semana 1–7) ou mensal (dia 1–28, existe em todos os meses).
 */
export function nextRunAt(timing: ScheduleTiming, after: Date, timeZone: string): Date {
  const hour = Math.min(23, Math.max(0, Math.trunc(timing.hour)));
  const local = zonedParts(after, timeZone);
  const base = Date.UTC(local.year, local.month - 1, local.day);
  for (let i = 0; i <= 62; i++) {
    const d = new Date(base + i * DAY_MS);
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth() + 1;
    const day = d.getUTCDate();
    const weekday = ((d.getUTCDay() + 6) % 7) + 1;
    if (timing.frequency === 'WEEKLY' && weekday !== (timing.dayOfWeek ?? 1)) continue;
    if (timing.frequency === 'MONTHLY' && day !== (timing.dayOfMonth ?? 1)) continue;
    const candidate = zonedTimeToUtc(y, m, day, hour, timeZone);
    if (candidate.getTime() > after.getTime()) return candidate;
  }
  throw new Error('Não foi possível calcular a próxima execução');
}

/** Data/hora legível em pt-PT no fuso (cabeçalhos de exportação e emails). */
export function formatDateTimePt(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('pt-PT', {
    timeZone,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

/** AAAA-MM-DD → DD/MM/AAAA */
export function formatDayPt(day: string): string {
  const [y, m, d] = splitDay(day);
  return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
}
