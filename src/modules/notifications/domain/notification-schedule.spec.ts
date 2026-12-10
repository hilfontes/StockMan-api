import { groupByUser, isDue, localDateKey, localWeekKey, localWeekday, startOfLocalDay } from './notification-schedule';

const TZ = 'Africa/Luanda'; // UTC+1, sem hora de verão

describe('Notificações — calendário das tarefas', () => {
  it('data local no fuso da aplicação (23:30 UTC já é o dia seguinte em Luanda)', () => {
    expect(localDateKey(new Date('2026-12-10T23:30:00Z'), TZ)).toBe('2026-12-11');
    expect(localDateKey(new Date('2026-12-10T22:30:00Z'), TZ)).toBe('2026-12-10');
  });

  it('início do dia local', () => {
    expect(startOfLocalDay(new Date('2026-12-10T12:00:00Z'), TZ).toISOString()).toBe('2026-12-09T23:00:00.000Z');
  });

  it('semana começa à segunda-feira', () => {
    // 10/12/2026 é quinta-feira
    expect(localWeekday(new Date('2026-12-10T12:00:00Z'), TZ)).toBe(3);
    expect(localWeekKey(new Date('2026-12-10T12:00:00Z'), TZ)).toBe('2026-12-07');
    expect(localWeekKey(new Date('2026-12-07T08:00:00Z'), TZ)).toBe('2026-12-07');
    expect(localWeekKey(new Date('2026-12-13T20:00:00Z'), TZ)).toBe('2026-12-07');
  });

  it('tarefa diária das 08:00 locais (e recuperação mais tarde no mesmo dia); semanal só à segunda', () => {
    expect(isDue(new Date('2026-12-10T06:59:00Z'), TZ, 8)).toBe(false); // 07:59 local
    expect(isDue(new Date('2026-12-10T07:00:00Z'), TZ, 8)).toBe(true); // 08:00 local
    expect(isDue(new Date('2026-12-10T15:00:00Z'), TZ, 8)).toBe(true);
    expect(isDue(new Date('2026-12-10T07:00:00Z'), TZ, 8, 0)).toBe(false); // quinta
    expect(isDue(new Date('2026-12-07T07:00:00Z'), TZ, 8, 0)).toBe(true); // segunda
  });

  it('agrupa linhas por destinatário (um email por utilizador)', () => {
    const rows = [
      { id: 1, users: ['a', 'b'] },
      { id: 2, users: ['a', 'a'] },
    ];
    const map = groupByUser(rows, (r) => r.users);
    expect(map.get('a')?.map((r) => r.id)).toEqual([1, 2]);
    expect(map.get('b')?.map((r) => r.id)).toEqual([1]);
  });
});
