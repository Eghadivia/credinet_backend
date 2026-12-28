import {
  FundingEventSource,
  FundingEventStatus,
  PaymentEnvironment,
  Prisma,
  WalletLedgerType,
} from '@prisma/client';

export const FUNDING_REVERSAL_NOTE =
  'Reversal of incorrect historical VTUGate funding transaction';

export class FundingReversalError extends Error {
  constructor(
    readonly code:
      | 'NOT_FOUND'
      | 'NOT_A_FUNDING_CREDIT'
      | 'WRONG_WALLET'
      | 'ALREADY_REVERSED'
      | 'INSUFFICIENT_BALANCE',
    message: string,
  ) {
    super(message);
  }
}

export type FundingReversalInput = {
  providerRef: string;
  reason: string;
  approvedBy: string;
  environment: PaymentEnvironment;
  /** Refuse unless the credit belongs to this wallet. */
  expectedWalletId?: string;
  allowNegativeBalance?: boolean;
  provider?: string;
};

export type FundingReversalResult = {
  providerRef: string;
  walletId: string;
  userId: string;
  originalLedgerId: string;
  reversalLedgerId: string;
  amount: number;
  balanceBefore: number;
  balanceAfter: number;
};

/**
 * Posts a DEBIT_FUND_REVERSAL for one CREDIT_FUND row. Run inside a
 * transaction. The original ledger row is never changed or deleted;
 * `WalletLedger.reversesLedgerId` is unique, so a second reversal of the
 * same credit fails at the database even under concurrency.
 */
export async function reverseFundingCredit(
  tx: Prisma.TransactionClient,
  input: FundingReversalInput,
): Promise<FundingReversalResult> {
  const provider = input.provider ?? 'vtugate';
  const original = await tx.walletLedger.findUnique({
    where: { vtugateEventRef: input.providerRef },
  });
  if (!original) {
    throw new FundingReversalError(
      'NOT_FOUND',
      `No wallet credit found for ${input.providerRef}`,
    );
  }
  if (original.type !== WalletLedgerType.CREDIT_FUND) {
    throw new FundingReversalError(
      'NOT_A_FUNDING_CREDIT',
      `${input.providerRef} is a ${original.type} row, not a funding credit`,
    );
  }
  if (input.expectedWalletId && original.walletId !== input.expectedWalletId) {
    throw new FundingReversalError(
      'WRONG_WALLET',
      `${input.providerRef} belongs to wallet ${original.walletId}, not ${input.expectedWalletId}`,
    );
  }
  const existing = await tx.walletLedger.findUnique({
    where: { reversesLedgerId: original.id },
  });
  if (existing) {
    throw new FundingReversalError(
      'ALREADY_REVERSED',
      `${input.providerRef} was already reversed by ledger row ${existing.id}`,
    );
  }

  const amount = Number(original.amount);
  const wallet = await tx.wallet.findUnique({
    where: { id: original.walletId },
  });
  if (!wallet) {
    throw new FundingReversalError(
      'NOT_FOUND',
      `Wallet ${original.walletId} no longer exists`,
    );
  }
  const balanceBefore = Number(wallet.balance);
  if (!input.allowNegativeBalance && balanceBefore < amount) {
    throw new FundingReversalError(
      'INSUFFICIENT_BALANCE',
      `Reversing ${amount} would make wallet ${wallet.id} negative (balance ${balanceBefore})`,
    );
  }

  const after = await tx.wallet.update({
    where: { id: wallet.id },
    data: { balance: { decrement: amount } },
  });
  const reason = input.reason.trim() || FUNDING_REVERSAL_NOTE;
  const reversal = await tx.walletLedger.create({
    data: {
      walletId: wallet.id,
      userId: wallet.userId,
      type: WalletLedgerType.DEBIT_FUND_REVERSAL,
      amount,
      balanceAfter: after.balance,
      reversesLedgerId: original.id,
      note: `${reason} Original reference: ${input.providerRef}`,
    },
  });

  const now = new Date();
  await tx.fundingEvent.upsert({
    where: {
      provider_providerRef: { provider, providerRef: input.providerRef },
    },
    create: {
      provider,
      providerRef: input.providerRef,
      environment: input.environment,
      status: FundingEventStatus.REVERSED,
      source: FundingEventSource.LEDGER_BACKFILL,
      reason: `REVERSED: ${reason}`,
      amount,
      walletId: wallet.id,
      userId: wallet.userId,
      externalRef: wallet.externalRef,
      ledgerId: original.id,
      reversalLedgerId: reversal.id,
      resolvedBy: input.approvedBy,
      resolvedAt: now,
    },
    update: {
      status: FundingEventStatus.REVERSED,
      reason: `REVERSED: ${reason}`,
      reversalLedgerId: reversal.id,
      resolvedBy: input.approvedBy,
      resolvedAt: now,
    },
  });

  return {
    providerRef: input.providerRef,
    walletId: wallet.id,
    userId: wallet.userId,
    originalLedgerId: original.id,
    reversalLedgerId: reversal.id,
    amount,
    balanceBefore,
    balanceAfter: Number(after.balance),
  };
}
