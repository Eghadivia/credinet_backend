export const PROVIDER_FOLLOW_UP_MS = 2 * 60 * 60 * 1000;

export type ProviderVerdict = 'success' | 'failed' | 'pending';

export type ProviderSettlement = {
  status: 'SUCCESS' | 'REFUNDED' | 'PROCESSING';
  shouldRefund: boolean;
  shouldRecordProfit: boolean;
  clearProfit: boolean;
  keepWatching: boolean;
};

/**
 * Decide the next CrediNet state from a VTUGate verdict.
 * A lookup that is still pending never becomes SUCCESS or a refund.
 * A failure refunds once. A later failure after SUCCESS still refunds once.
 */
export function settleProviderWatch(input: {
  now: Date;
  createdAt: Date;
  currentStatus: string;
  alreadyRefunded: boolean;
  verdict: ProviderVerdict;
}): ProviderSettlement {
  const status = input.currentStatus.toUpperCase();
  if (
    input.alreadyRefunded ||
    status === 'REFUNDED' ||
    status === 'REFUND_PENDING'
  ) {
    return {
      status: 'REFUNDED',
      shouldRefund: false,
      shouldRecordProfit: false,
      clearProfit: false,
      keepWatching: false,
    };
  }

  const withinWindow =
    input.now.getTime() - input.createdAt.getTime() < PROVIDER_FOLLOW_UP_MS;

  if (input.verdict === 'failed') {
    return {
      status: 'REFUNDED',
      shouldRefund: true,
      shouldRecordProfit: false,
      clearProfit: true,
      keepWatching: false,
    };
  }

  if (input.verdict === 'success') {
    return {
      status: 'SUCCESS',
      shouldRefund: false,
      shouldRecordProfit: status !== 'SUCCESS',
      clearProfit: false,
      keepWatching: withinWindow,
    };
  }

  if (status === 'SUCCESS') {
    return {
      status: 'SUCCESS',
      shouldRefund: false,
      shouldRecordProfit: false,
      clearProfit: false,
      keepWatching: withinWindow,
    };
  }

  return {
    status: 'PROCESSING',
    shouldRefund: false,
    shouldRecordProfit: false,
    clearProfit: false,
    keepWatching: withinWindow,
  };
}
