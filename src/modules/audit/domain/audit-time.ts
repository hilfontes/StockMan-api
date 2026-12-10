/** Datas da auditoria no fuso da aplicação (APP_TIMEZONE, ex.: Africa/Luanda). Funções puras. */
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

function offsetMs(date: Date, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour) % 24, Number(parts.minute), Number(parts.second));
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** Instante UTC da meia-noite local do dia AAAA-MM-DD no fuso indicado. */
export function zonedDayStart(isoDay: string, timeZone: string): Date {
  const m = ISO_DAY.exec(isoDay);
  if (!m) throw new Error(`Data inválida: ${isoDay}`);
  const guess = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const first = guess - offsetMs(new Date(guess), timeZone);
  // segunda passagem para mudanças de hora junto à meia-noite
  return new Date(guess - offsetMs(new Date(first), timeZone));
}

/** Dia seguinte (AAAA-MM-DD). */
export function nextIsoDay(isoDay: string): string {
  const d = new Date(`${isoDay}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** "dd/mm/aaaa hh:mm:ss" no fuso indicado (exportações). */
export function formatDateTimeSeconds(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('pt-PT', {
    timeZone,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
    .format(date)
    .replace(',', '');
}
