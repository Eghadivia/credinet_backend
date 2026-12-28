export const APP_TIME_ZONE = 'Africa/Lagos';

export type LagosDateParts = { year: number; month: number; day: number };

type LagosDateTimeParts = LagosDateParts & {
  hour: number;
  minute: number;
  second: number;
};

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

function readZonedParts(date: Date, timeZone: string): LagosDateTimeParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value ?? '0');
  let hour = get('hour');
  if (hour === 24) hour = 0;
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour,
    minute: get('minute'),
    second: get('second'),
  };
}

export function lagosDateParts(date: Date): LagosDateParts {
  const parts = readZonedParts(date, APP_TIME_ZONE);
  return { year: parts.year, month: parts.month, day: parts.day };
}

/** UTC instant for a wall-clock time in Africa/Lagos. */
export function lagosWallTimeToUtc(parts: LagosDateTimeParts): Date {
  const target = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  let utc = target;
  for (let i = 0; i < 3; i++) {
    const zoned = readZonedParts(new Date(utc), APP_TIME_ZONE);
    const zonedAsUtc = Date.UTC(
      zoned.year,
      zoned.month - 1,
      zoned.day,
      zoned.hour,
      zoned.minute,
      zoned.second,
    );
    const offset = zonedAsUtc - utc;
    const next = target - offset;
    if (next === utc) break;
    utc = next;
  }
  return new Date(utc);
}

export function lagosStart(parts: LagosDateParts): Date {
  return lagosWallTimeToUtc({ ...parts, hour: 0, minute: 0, second: 0 });
}

export function shiftLagosDate(parts: LagosDateParts, days: number): LagosDateParts {
  const noon = new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 12));
  noon.setUTCDate(noon.getUTCDate() + days);
  return lagosDateParts(noon);
}

export function formatLagosIsoDate(parts: LagosDateParts): string {
  const month = String(parts.month).padStart(2, '0');
  const day = String(parts.day).padStart(2, '0');
  return `${parts.year}-${month}-${day}`;
}

export function lagosWeekday(date: Date): number {
  const label = new Intl.DateTimeFormat('en-US', {
    timeZone: APP_TIME_ZONE,
    weekday: 'short',
  }).format(date);
  const map: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  return map[label] ?? 0;
}

const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

export function lagosWeekdayName(parts: LagosDateParts): string {
  return WEEKDAY_NAMES[lagosWeekday(lagosStart(parts))];
}

export function parseLagosDate(value: string): LagosDateParts | null {
  const match = DATE_ONLY.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const parsed = lagosDateParts(lagosStart({ year, month, day }));
  if (parsed.year !== year || parsed.month !== month || parsed.day !== day) {
    return null;
  }
  return parsed;
}

export function isDateOnly(value: string): boolean {
  return DATE_ONLY.test(value.trim());
}

export type LagosWeek = {
  from: Date;
  to: Date;
  startDate: string;
  endDate: string;
  days: LagosDateParts[];
};

/** Full Monday–Sunday week in Africa/Lagos, as a half-open UTC interval. */
export function lagosWeekBounds(anchor: Date = new Date()): LagosWeek {
  const today = lagosDateParts(anchor);
  const daysSinceMonday = (lagosWeekday(anchor) + 6) % 7;
  const monday = shiftLagosDate(today, -daysSinceMonday);
  const days = Array.from({ length: 7 }, (_, index) =>
    shiftLagosDate(monday, index),
  );
  return {
    from: lagosStart(monday),
    to: lagosStart(shiftLagosDate(monday, 7)),
    startDate: formatLagosIsoDate(monday),
    endDate: formatLagosIsoDate(days[6]),
    days,
  };
}

export type CreatedAtRange = {
  gte?: Date;
  lte?: Date;
  lt?: Date;
};

/**
 * Calendar dates (`YYYY-MM-DD`) are Africa/Lagos days.
 * Full timestamps stay absolute instants.
 */
export function createdAtRange(
  from?: string,
  to?: string,
): CreatedAtRange | undefined {
  if (!from?.trim() && !to?.trim()) return undefined;
  const range: CreatedAtRange = {};

  if (from?.trim()) {
    if (isDateOnly(from)) {
      const parts = parseLagosDate(from);
      if (parts) range.gte = lagosStart(parts);
    } else {
      const instant = new Date(from);
      if (!Number.isNaN(instant.getTime())) range.gte = instant;
    }
  }

  if (to?.trim()) {
    if (isDateOnly(to)) {
      const parts = parseLagosDate(to);
      if (parts) range.lt = lagosStart(shiftLagosDate(parts, 1));
    } else {
      const instant = new Date(to);
      if (!Number.isNaN(instant.getTime())) range.lte = instant;
    }
  }

  if (!range.gte && !range.lte && !range.lt) return undefined;
  return range;
}

export function formatLagosDateTime(value: Date | string | number): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const formatted = new Intl.DateTimeFormat('en-GB', {
    timeZone: APP_TIME_ZONE,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(date);
  return `${formatted.replace(/\b(am|pm)\b/gi, (m) => m.toUpperCase())} WAT`;
}

export function lagosMonthLabel(year: number, month: number): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: APP_TIME_ZONE,
    month: 'short',
  }).format(lagosStart({ year, month, day: 1 }));
}
