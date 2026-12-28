import { FundingEventStatus, FundingRefOrigin } from '@prisma/client';
import type { FundingEnvironmentState } from './funding-environment';

/**
 * Decides whether a provider funding event may be credited automatically.
 * A deposit is credited only when every check proves this environment and
 * this wallet own it. Anything uncertain is quarantined for an admin; refs
 * belonging to the other environment are marked FOREIGN and never credited.
 */
export type FundingCandidate = {
  externalRef: string;
  providerRef: string;
  amount: number;
  providerDate: Date | null;
  receivingAccount: string | null;
  /** Reconciliation rows must carry a provider date. */
  requireProviderDate: boolean;
};

export type OwningWallet = {
  id: string;
  userId: string;
  externalRef: string;
  externalRefOrigin: FundingRefOrigin;
  externalRefLinkedAt: Date;
  accounts: unknown;
};

export type OwnershipDecision = {
  status: FundingEventStatus;
  reason: string;
};

/** Allowed clock difference between VTUGate and this server. */
export const LINK_CLOCK_SKEW_MS = 60_000;

export function isEnvironmentRef(ref: string, prefix: string): boolean {
  return Boolean(prefix) && ref.startsWith(prefix);
}

/** Legacy refs (no prefix) are only trusted when proven to be this wallet's. */
export function walletOwnsRef(
  wallet: OwningWallet,
  state: Pick<FundingEnvironmentState, 'refPrefix'>,
): boolean {
  if (wallet.externalRefOrigin === FundingRefOrigin.VERIFIED) {
    return true;
  }
  if (isEnvironmentRef(wallet.externalRef, state.refPrefix)) {
    return true;
  }
  return (
    wallet.externalRefOrigin === FundingRefOrigin.ISSUED &&
    wallet.externalRef === wallet.userId
  );
}

function accountNumbers(accounts: unknown): string[] {
  if (!Array.isArray(accounts)) {
    return [];
  }
  return accounts
    .map((a) =>
      a && typeof a === 'object'
        ? (() => {
            const n = (a as Record<string, unknown>).acctNum;
            return typeof n === 'string' || typeof n === 'number'
              ? String(n)
              : '';
          })()
        : '',
    )
    .filter(Boolean);
}

export function decideFundingOwnership(
  state: Pick<
    FundingEnvironmentState,
    'enabled' | 'refPrefix' | 'foreignRefPrefix'
  >,
  event: FundingCandidate,
  wallet: OwningWallet | null,
): OwnershipDecision {
  const Q = FundingEventStatus.QUARANTINED;

  if (!state.enabled) {
    return {
      status: FundingEventStatus.REJECTED,
      reason: 'FUNDING_DISABLED: payment environment or merchant check failed',
    };
  }
  if (!Number.isFinite(event.amount) || event.amount <= 0) {
    return { status: FundingEventStatus.REJECTED, reason: 'INVALID_AMOUNT' };
  }
  if (isEnvironmentRef(event.externalRef, state.foreignRefPrefix)) {
    return {
      status: FundingEventStatus.FOREIGN,
      reason:
        'FOREIGN_ENVIRONMENT_REF: customer belongs to the other environment',
    };
  }
  if (!wallet) {
    return {
      status: Q,
      reason:
        'NO_WALLET_FOR_CUSTOMER: no wallet in this database owns this external_ref',
    };
  }
  if (!walletOwnsRef(wallet, state)) {
    return {
      status: Q,
      reason:
        'UNVERIFIED_CUSTOMER_OWNERSHIP: wallet was linked to a recovered VTUGate customer that another environment may also use',
    };
  }
  if (event.receivingAccount) {
    const own = accountNumbers(wallet.accounts);
    if (own.length && !own.includes(event.receivingAccount)) {
      return {
        status: Q,
        reason: `ACCOUNT_MISMATCH: receiving account ${event.receivingAccount} is not on this wallet`,
      };
    }
  }
  if (!event.providerDate) {
    if (event.requireProviderDate) {
      return { status: Q, reason: 'MISSING_PROVIDER_DATE' };
    }
  } else if (
    event.providerDate.getTime() <
    wallet.externalRefLinkedAt.getTime() - LINK_CLOCK_SKEW_MS
  ) {
    return {
      status: Q,
      reason:
        'PREDATES_WALLET_LINK: deposit happened before this wallet was linked to the customer',
    };
  }
  return { status: FundingEventStatus.CREDITED, reason: 'OWNERSHIP_VERIFIED' };
}

/** VTUGate dates look like "2026-11-03 01:53:14" and are UTC. */
export function parseProviderDate(value: unknown): Date | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  if (typeof value !== 'string' && !(value instanceof Date)) {
    return null;
  }
  const text = value instanceof Date ? value.toISOString() : value.trim();
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)
    ? `${text.replace(' ', 'T')}Z`
    : text;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}
