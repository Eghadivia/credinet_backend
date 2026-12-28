import {
  buildProfitSnapshot,
  clearedProfitPatch,
  isRealizedProfitStatus,
  realizedProfitPatch,
  resolveProfitRange,
} from './profit-snapshot';

describe('profit snapshot', () => {
  it('records markup as customer amount minus provider amount', () => {
    const snapshot = buildProfitSnapshot(1020, 2);
    expect(snapshot.customerAmount).toBe(1020);
    expect(snapshot.providerAmount).toBe(1000);
    expect(snapshot.markupPercent).toBe(2);
    expect(snapshot.profitAmount).toBe(20);
  });

  it.each([
    ['AIRTIME', 500, 4],
    ['DATA', 1050, 5],
    ['CABLE', 2500, 2.5],
    ['ELECTRICITY', 2000, 1],
    ['EDUCATION', 1500, 3],
  ])('splits %s using the configured percent', (_service, customer, percent) => {
    const snapshot = buildProfitSnapshot(customer, percent);
    expect(snapshot.customerAmount).toBe(customer);
    expect(snapshot.profitAmount).toBeCloseTo(
      customer - snapshot.providerAmount,
      2,
    );
    expect(snapshot.profitAmount).toBeGreaterThan(0);
    expect(snapshot.providerAmount).toBeLessThan(customer);
  });

  it('does not invent profit when markup is zero', () => {
    const snapshot = buildProfitSnapshot(1000, 0);
    expect(snapshot.providerAmount).toBe(1000);
    expect(snapshot.profitAmount).toBe(0);
  });

  it('treats only SUCCESS as realized profit', () => {
    expect(isRealizedProfitStatus('SUCCESS')).toBe(true);
    for (const status of ['FAILED', 'CANCELLED', 'REFUNDED', 'EXPIRED', 'REFUND_PENDING', 'RETRY']) {
      expect(isRealizedProfitStatus(status)).toBe(false);
    }
  });

  it('clears profit on refund so a later sum cannot keep the old markup', () => {
    const snapshot = buildProfitSnapshot(1020, 2);
    const recorded = realizedProfitPatch(snapshot, new Date('2026-10-12T10:00:00Z'));
    expect(recorded.profitAmount).toBe(20);
    expect(clearedProfitPatch()).toEqual({
      profitAmount: null,
      providerCommission: null,
    });
  });

  it('writes the snapshot onto the same transaction instead of a second profit row', () => {
    const first = realizedProfitPatch(buildProfitSnapshot(1020, 2), new Date('2026-10-12T10:00:00Z'));
    const retry = realizedProfitPatch(buildProfitSnapshot(1020, 2), new Date('2026-10-12T10:05:00Z'));
    expect(retry.profitAmount).toBe(first.profitAmount);
    expect(retry.providerAmount).toBe(first.providerAmount);
  });

  it('builds today, week, month, and year windows in Africa/Lagos', () => {
    const now = new Date('2026-10-12T10:30:00Z');
    const today = resolveProfitRange('today', { now });
    const week = resolveProfitRange('week', { now });
    const month = resolveProfitRange('month', { now });
    const year = resolveProfitRange('year', { now });

    expect(today.from?.toISOString()).toBe('2026-10-11T23:00:00.000Z');
    expect(today.to?.toISOString()).toBe('2026-10-12T23:00:00.000Z');
    expect(week.from?.toISOString()).toBe('2026-10-11T23:00:00.000Z');
    expect(month.from?.toISOString()).toBe('2026-09-30T23:00:00.000Z');
    expect(year.from?.toISOString()).toBe('2025-12-31T23:00:00.000Z');
    expect(year.to?.toISOString()).toBe(today.to?.toISOString());
  });

  it('accepts an inclusive custom range and rejects an inverted one', () => {
    const range = resolveProfitRange('custom', {
      from: '2026-10-01',
      to: '2026-10-03',
    });
    expect(range.from?.toISOString()).toBe('2026-09-30T23:00:00.000Z');
    expect(range.to?.toISOString()).toBe('2026-10-03T23:00:00.000Z');
    expect(resolveProfitRange('custom', { from: '2026-10-05', to: '2026-10-01' })).toEqual({
      from: null,
      to: null,
    });
  });
});
