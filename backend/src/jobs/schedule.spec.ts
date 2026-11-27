import { missedToday } from './schedule';

// Asia/Colombo is UTC+05:30, so 04:00Z is 09:30 there. 2026-11-30 is a Monday.
const at = (iso: string) => new Date(iso);

describe('missedToday', () => {
  it('is false before the time and true from it onwards', () => {
    expect(missedToday('30 9 * * *', at('2026-11-30T03:59:00Z'), 'Asia/Colombo')).toBe(false);
    expect(missedToday('30 9 * * *', at('2026-11-30T04:00:00Z'), 'Asia/Colombo')).toBe(true);
    expect(missedToday('30 9 * * *', at('2026-11-30T12:00:00Z'), 'Asia/Colombo')).toBe(true);
  });

  it('only counts a weekly job on its day', () => {
    expect(missedToday('30 11 * * 1', at('2026-11-30T07:00:00Z'), 'Asia/Colombo')).toBe(true);
    expect(missedToday('30 11 * * 1', at('2026-12-01T07:00:00Z'), 'Asia/Colombo')).toBe(false);
  });

  it('ignores schedules that are not daily or weekly', () => {
    expect(missedToday('*/15 * * * *', at('2026-11-30T07:00:00Z'), 'Asia/Colombo')).toBe(false);
  });
});
