import { settleProviderWatch } from './provider-settlement';

const now = new Date('2026-10-13T12:00:00.000Z');
const createdAt = new Date('2026-10-13T11:30:00.000Z');

describe('VTUGate provider settlement', () => {
  it('keeps an initial success unconfirmed until VTUGate delivers', () => {
    const decision = settleProviderWatch({
      now,
      createdAt,
      currentStatus: 'PROCESSING',
      alreadyRefunded: false,
      verdict: 'pending',
    });
    expect(decision.status).toBe('PROCESSING');
    expect(decision.shouldRefund).toBe(false);
    expect(decision.shouldRecordProfit).toBe(false);
    expect(decision.keepWatching).toBe(true);
  });

  it('records success once VTUGate confirms delivery', () => {
    const decision = settleProviderWatch({
      now,
      createdAt,
      currentStatus: 'PROCESSING',
      alreadyRefunded: false,
      verdict: 'success',
    });
    expect(decision.status).toBe('SUCCESS');
    expect(decision.shouldRefund).toBe(false);
    expect(decision.shouldRecordProfit).toBe(true);
    expect(decision.keepWatching).toBe(true);
  });

  it('does not record profit again when success is confirmed twice', () => {
    const decision = settleProviderWatch({
      now,
      createdAt,
      currentStatus: 'SUCCESS',
      alreadyRefunded: false,
      verdict: 'success',
    });
    expect(decision.shouldRecordProfit).toBe(false);
    expect(decision.shouldRefund).toBe(false);
  });

  it('refunds once when a confirmed success later fails', () => {
    const decision = settleProviderWatch({
      now,
      createdAt,
      currentStatus: 'SUCCESS',
      alreadyRefunded: false,
      verdict: 'failed',
    });
    expect(decision.status).toBe('REFUNDED');
    expect(decision.shouldRefund).toBe(true);
    expect(decision.clearProfit).toBe(true);
    expect(decision.shouldRecordProfit).toBe(false);
  });

  it('refunds a processing purchase that VTUGate then fails', () => {
    const decision = settleProviderWatch({
      now,
      createdAt,
      currentStatus: 'PROCESSING',
      alreadyRefunded: false,
      verdict: 'failed',
    });
    expect(decision.shouldRefund).toBe(true);
    expect(decision.status).toBe('REFUNDED');
  });

  it('ignores a second failure after the wallet was refunded', () => {
    const decision = settleProviderWatch({
      now,
      createdAt,
      currentStatus: 'REFUNDED',
      alreadyRefunded: true,
      verdict: 'failed',
    });
    expect(decision.shouldRefund).toBe(false);
    expect(decision.keepWatching).toBe(false);
  });

  it('does not turn an unconfirmed purchase into success after the follow-up window', () => {
    const decision = settleProviderWatch({
      now: new Date('2026-10-13T14:00:00.000Z'),
      createdAt: new Date('2026-10-13T11:00:00.000Z'),
      currentStatus: 'PROCESSING',
      alreadyRefunded: false,
      verdict: 'pending',
    });
    expect(decision.status).toBe('PROCESSING');
    expect(decision.shouldRefund).toBe(false);
    expect(decision.shouldRecordProfit).toBe(false);
    expect(decision.keepWatching).toBe(false);
  });
});
