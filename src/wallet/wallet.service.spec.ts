/* eslint-disable @typescript-eslint/only-throw-error */
/* eslint-disable @typescript-eslint/require-await */
import { WalletLedgerType } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { WalletFundingChannel } from './funding/wallet-funding.types';
import { WalletService } from './wallet.service';

type WalletState = {
  id: string;
  userId: string;
  externalRef: string;
  balance: number;
};

type LedgerState = {
  walletId: string;
  userId: string;
  type: WalletLedgerType;
  amount: number;
  balanceAfter: number;
  vtugateEventRef: string;
  note?: string;
};

// Funding idempotency, ownership and environment isolation tests live in
// wallet-funding-isolation.spec.ts.

function createPurchaseHarness(initialBalance = 5000) {
  const wallet: WalletState = {
    id: 'wallet-id',
    userId: 'user-id',
    externalRef: 'user-id',
    balance: initialBalance,
  };
  const ledger: Array<LedgerState & { note?: string; transactionId?: string }> =
    [];

  const prisma = {
    $transaction: async (ops: unknown) => ops,
    wallet: {
      findUnique: async () => ({ ...wallet, kycComplete: true }),
      update: async ({ data }: any) => {
        wallet.balance += Number(data.balance.increment);
        return { ...wallet };
      },
      updateMany: async ({ where, data }: any) => {
        const min = Number(where.balance?.gte ?? 0);
        if (wallet.balance < min) {
          return { count: 0 };
        }
        wallet.balance -= Number(data.balance.decrement);
        return { count: 1 };
      },
      create: async ({ data }: any) => {
        Object.assign(wallet, data, { id: 'wallet-id' });
        return { ...wallet };
      },
    },
    walletLedger: {
      create: async ({ data }: any) => {
        ledger.push(data);
        return data;
      },
      count: async ({ where }: any) =>
        ledger.filter((row) => {
          if (
            where.transactionId &&
            row.transactionId !== where.transactionId
          ) {
            return false;
          }
          if (where.type && row.type !== where.type) {
            return false;
          }
          return true;
        }).length,
      findMany: async () => ledger,
    },
  };

  const service = new WalletService(
    prisma as unknown as PrismaService,
    { name: 'test' } as unknown as WalletFundingChannel,
    { get: () => undefined } as any,
    {} as any,
  );

  return { service, wallet, ledger };
}

describe('WalletService purchase and refund ledger', () => {
  it('debits only the customer charge for a successful airtime purchase', async () => {
    const { service, wallet, ledger } = createPurchaseHarness(200);
    await service.debitPurchase({
      userId: 'user-id',
      amount: 102,
      transactionId: 'airtime-1',
      note: 'AIRTIME tx_airtime',
    });
    expect(wallet.balance).toBe(98);
    expect(ledger).toHaveLength(1);
    expect(ledger[0].type).toBe(WalletLedgerType.DEBIT_PURCHASE);
    expect(ledger[0].amount).toBe(102);
  });

  it('debits only the customer charge for successful data and cable purchases', async () => {
    const { service, wallet } = createPurchaseHarness(3000);
    await service.debitPurchase({
      userId: 'user-id',
      amount: 496.74,
      transactionId: 'data-1',
    });
    await service.debitPurchase({
      userId: 'user-id',
      amount: 1946.16,
      transactionId: 'cable-ok',
    });
    expect(wallet.balance).toBeCloseTo(557.1, 2);
  });

  it('refunds a failed VTUGate cable purchase once', async () => {
    const { service, wallet, ledger } = createPurchaseHarness(1946.16);
    await service.debitPurchase({
      userId: 'user-id',
      amount: 1946.16,
      transactionId: 'cable-fail',
    });
    const first = await service.creditRefund({
      userId: 'user-id',
      amount: 1946.16,
      transactionId: 'cable-fail',
      note: 'VTUGate reported this cable purchase as failed',
    });
    const duplicate = await service.creditRefund({
      userId: 'user-id',
      amount: 1946.16,
      transactionId: 'cable-fail',
      note: 'VTUGate reported this cable purchase as failed',
    });
    expect(first).toEqual({ credited: true });
    expect(duplicate).toEqual({ credited: false, duplicate: true });
    expect(wallet.balance).toBe(1946.16);
    expect(
      ledger.filter((row) => row.type === WalletLedgerType.CREDIT_REFUND),
    ).toHaveLength(1);
  });

  it('does not debit the provider amount or profit separately', async () => {
    const { service, wallet, ledger } = createPurchaseHarness(200);
    await service.debitPurchase({
      userId: 'user-id',
      amount: 102,
      transactionId: 'marked-up',
    });
    expect(wallet.balance).toBe(98);
    expect(ledger.reduce((sum, row) => sum + Number(row.amount), 0)).toBe(102);
  });
});
