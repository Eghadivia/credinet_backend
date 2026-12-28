import {
  createdAtRange,
  formatLagosDateTime,
  lagosDateParts,
  lagosWeekBounds,
  lagosWeekdayName,
} from './lagos-time';

describe('Africa/Lagos time', () => {
  const tuesdayMorning = new Date('2026-10-13T08:30:00.000Z');

  it('treats a UTC instant as the Lagos calendar day', () => {
    expect(lagosDateParts(tuesdayMorning)).toEqual({
      year: 2026,
      month: 10,
      day: 13,
    });
  });

  it('returns Monday through Sunday for the week containing the anchor', () => {
    const week = lagosWeekBounds(tuesdayMorning);
    expect(week.startDate).toBe('2026-10-12');
    expect(week.endDate).toBe('2026-10-18');
    expect(week.from.toISOString()).toBe('2026-10-11T23:00:00.000Z');
    expect(week.to.toISOString()).toBe('2026-10-18T23:00:00.000Z');
    expect(week.days.map((day) => lagosWeekdayName(day))).toEqual([
      'Monday',
      'Tuesday',
      'Wednesday',
      'Thursday',
      'Friday',
      'Saturday',
      'Sunday',
    ]);
  });

  it('interprets YYYY-MM-DD filters as Lagos calendar days', () => {
    const range = createdAtRange('2026-10-13', '2026-10-13');
    expect(range?.gte?.toISOString()).toBe('2026-10-12T23:00:00.000Z');
    expect(range?.lt?.toISOString()).toBe('2026-10-13T23:00:00.000Z');
  });

  it('formats instants in West Africa Time', () => {
    expect(formatLagosDateTime(tuesdayMorning)).toBe('13 Oct 2026, 9:30 AM WAT');
  });
});
