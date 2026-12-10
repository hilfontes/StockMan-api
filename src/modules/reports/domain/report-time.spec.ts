import { addDays, daysBetween, endOfDay, isIsoDay, nextRunAt, startOfDay, todayIn, zonedTimeToUtc } from './report-time';

const LUANDA = 'Africa/Luanda'; // UTC+1, sem hora de verão
const LISBON = 'Europe/Lisbon'; // UTC+0 / UTC+1 (DST)

describe('report-time', () => {
  it('converte hora local em UTC', () => {
    expect(zonedTimeToUtc(2026, 12, 10, 8, LUANDA).toISOString()).toBe('2026-12-10T07:00:00.000Z');
    expect(zonedTimeToUtc(2026, 7, 1, 8, LISBON).toISOString()).toBe('2026-07-01T07:00:00.000Z');
    expect(zonedTimeToUtc(2026, 1, 1, 8, LISBON).toISOString()).toBe('2026-01-01T08:00:00.000Z');
  });

  it('calcula início e fim do dia no fuso', () => {
    expect(startOfDay('2026-12-10', LUANDA).toISOString()).toBe('2026-12-09T23:00:00.000Z');
    expect(endOfDay('2026-12-10', LUANDA).toISOString()).toBe('2026-12-10T23:00:00.000Z');
  });

  it('hoje no fuso muda à meia-noite local', () => {
    expect(todayIn(LUANDA, new Date('2026-12-10T22:59:00Z'))).toBe('2026-12-10');
    expect(todayIn(LUANDA, new Date('2026-12-10T23:00:00Z'))).toBe('2026-12-11');
  });

  it('aritmética de datas', () => {
    expect(addDays('2026-02-27', 2)).toBe('2026-03-01');
    expect(daysBetween('2026-11-01', '2026-11-30')).toBe(29);
    expect(isIsoDay('2026-02-30')).toBe(false);
    expect(isIsoDay('2026-02-28')).toBe(true);
  });

  describe('nextRunAt', () => {
    it('diário: hoje se a hora ainda não passou, senão amanhã', () => {
      const timing = { frequency: 'DAILY' as const, hour: 8 };
      expect(nextRunAt(timing, new Date('2026-12-10T06:30:00Z'), LUANDA).toISOString()).toBe('2026-12-10T07:00:00.000Z');
      expect(nextRunAt(timing, new Date('2026-12-10T07:00:00Z'), LUANDA).toISOString()).toBe('2026-12-11T07:00:00.000Z');
    });

    it('diário perto da meia-noite usa o dia local', () => {
      // 23:30 UTC de 10/12 = 00:30 de 11/12 em Luanda → 01:00 local de 11/12
      expect(nextRunAt({ frequency: 'DAILY', hour: 1 }, new Date('2026-12-10T23:30:00Z'), LUANDA).toISOString()).toBe('2026-12-11T00:00:00.000Z');
    });

    it('semanal: dia da semana 1 = segunda … 7 = domingo', () => {
      // 10/12/2026 é quinta-feira
      expect(nextRunAt({ frequency: 'WEEKLY', hour: 9, dayOfWeek: 1 }, new Date('2026-12-10T12:00:00Z'), LUANDA).toISOString()).toBe(
        '2026-12-14T08:00:00.000Z',
      );
      expect(nextRunAt({ frequency: 'WEEKLY', hour: 9, dayOfWeek: 7 }, new Date('2026-12-10T12:00:00Z'), LUANDA).toISOString()).toBe(
        '2026-12-13T08:00:00.000Z',
      );
      expect(nextRunAt({ frequency: 'WEEKLY', hour: 18, dayOfWeek: 4 }, new Date('2026-12-10T12:00:00Z'), LUANDA).toISOString()).toBe(
        '2026-12-10T17:00:00.000Z',
      );
    });

    it('mensal: dia 1–28, avança para o mês seguinte (e ano)', () => {
      expect(nextRunAt({ frequency: 'MONTHLY', hour: 7, dayOfMonth: 5 }, new Date('2026-12-10T12:00:00Z'), LUANDA).toISOString()).toBe(
        '2027-01-05T06:00:00.000Z',
      );
      expect(nextRunAt({ frequency: 'MONTHLY', hour: 7, dayOfMonth: 28 }, new Date('2027-02-01T00:00:00Z'), LUANDA).toISOString()).toBe(
        '2027-02-28T06:00:00.000Z',
      );
    });

    it('respeita a hora de verão do fuso', () => {
      expect(nextRunAt({ frequency: 'DAILY', hour: 8 }, new Date('2026-07-01T00:00:00Z'), LISBON).toISOString()).toBe('2026-07-01T07:00:00.000Z');
    });

    it('é sempre posterior ao instante de referência', () => {
      const after = new Date('2026-12-14T08:00:00Z');
      const next = nextRunAt({ frequency: 'WEEKLY', hour: 9, dayOfWeek: 1 }, after, LUANDA);
      expect(next.getTime()).toBeGreaterThan(after.getTime());
      expect(next.toISOString()).toBe('2026-12-21T08:00:00.000Z');
    });
  });
});
