import { parseMarkupPercent, toProviderAmount } from './pricing-markup.util';
import {
  APP_TIME_ZONE,
  lagosDateParts,
  lagosStart,
  lagosWeekday,
  parseLagosDate,
  shiftLagosDate,
} from 'src/time/lagos-time';

export const PROFIT_TIME_ZONE = APP_TIME_ZONE;

export {
  lagosDateParts,
  lagosStart,
  shiftLagosDate,
} from 'src/time/lagos-time';

export const PROFIT_SERVICE_TYPES = [
  'AIRTIME',
  'DATA',
  'CABLE',
  'ELECTRICITY',
  'EDUCATION',
] as const;

export type ProfitServiceType = (typeof PROFIT_SERVICE_TYPES)[number];

/** Purchases that already sent the unmarked amount before this snapshot existed. */
export const HISTORICAL_MARKUP_FULFILLMENT_TYPES = ['DATA', 'CABLE'] as const;

export type ProfitSnapshot = {
  customerAmount: number;
  providerAmount: number;
  markupPercent: number;
  profitAmount: number;
};

export type ProfitPeriod =
  | 'today'
  | 'yesterday'
  | 'week'
  | 'month'
  | 'last_month'
  | 'year'
  | 'custom'
  | 'all';

export function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * profit = amount charged to the customer − amount sent to the provider.
 * Markup 0 keeps provider amount equal to the customer amount.
 */
export function buildProfitSnapshot(
  customerAmount: number,
  markupPercent: unknown,
): ProfitSnapshot {
  const customer = roundMoney(Number(customerAmount) || 0);
  const percent = parseMarkupPercent(markupPercent);
  const provider = roundMoney(toProviderAmount(customer, percent) ?? customer);
  return {
    customerAmount: customer,
    providerAmount: provider,
    markupPercent: percent,
    profitAmount: roundMoney(customer - provider),
  };
}

export function isRealizedProfitStatus(
  status: string | null | undefined,
): boolean {
  return status === 'SUCCESS';
}

/** Drop realized profit when a purchase does not complete successfully. */
export function clearedProfitPatch(): {
  profitAmount: null;
  providerCommission: null;
} {
  return { profitAmount: null, providerCommission: null };
}

export function realizedProfitPatch(
  snapshot: ProfitSnapshot,
  completedAt: Date,
): {
  providerAmount: number;
  markupPercent: number;
  profitAmount: number;
  completedAt: Date;
} {
  return {
    providerAmount: snapshot.providerAmount,
    markupPercent: snapshot.markupPercent,
    profitAmount: snapshot.profitAmount,
    completedAt,
  };
}

export type ProfitRange = { from: Date | null; to: Date | null };

/** Inclusive calendar bounds in Africa/Lagos, returned as a half-open UTC interval. */
export function resolveProfitRange(
  period: ProfitPeriod,
  options?: { from?: string; to?: string; now?: Date },
): ProfitRange {
  const now = options?.now ?? new Date();
  if (period === 'all') {
    return { from: null, to: null };
  }

  const today = lagosDateParts(now);
  const startToday = lagosStart(today);
  const startTomorrow = lagosStart(shiftLagosDate(today, 1));

  if (period === 'today') {
    return { from: startToday, to: startTomorrow };
  }
  if (period === 'yesterday') {
    const y = shiftLagosDate(today, -1);
    return { from: lagosStart(y), to: startToday };
  }
  if (period === 'week') {
    const daysSinceMonday = (lagosWeekday(now) + 6) % 7;
    const monday = shiftLagosDate(today, -daysSinceMonday);
    return { from: lagosStart(monday), to: startTomorrow };
  }
  if (period === 'month') {
    return {
      from: lagosStart({ year: today.year, month: today.month, day: 1 }),
      to: startTomorrow,
    };
  }
  if (period === 'last_month') {
    const month = today.month === 1 ? 12 : today.month - 1;
    const year = today.month === 1 ? today.year - 1 : today.year;
    return {
      from: lagosStart({ year, month, day: 1 }),
      to: lagosStart({ year: today.year, month: today.month, day: 1 }),
    };
  }
  if (period === 'year') {
    return {
      from: lagosStart({ year: today.year, month: 1, day: 1 }),
      to: startTomorrow,
    };
  }

  const fromParts = options?.from ? parseLagosDate(options.from) : null;
  const toParts = options?.to ? parseLagosDate(options.to) : null;
  if (!fromParts || !toParts) {
    return { from: null, to: null };
  }
  const from = lagosStart(fromParts);
  const to = lagosStart(shiftLagosDate(toParts, 1));
  if (to.getTime() <= from.getTime()) {
    return { from: null, to: null };
  }
  return { from, to };
}

export function isProfitPeriod(value: string): value is ProfitPeriod {
  return [
    'today',
    'yesterday',
    'week',
    'month',
    'last_month',
    'year',
    'custom',
    'all',
  ].includes(value);
}
