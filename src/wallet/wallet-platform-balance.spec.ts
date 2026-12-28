/* eslint-disable @typescript-eslint/require-await */
import { WalletLedgerType } from '@prisma/client';
import { WalletService } from './wallet.service';
import { ledgerBalanceFromRows } from './wallet-ledger.util';

describe('WalletService.getPlatformWalletBalance', () => {
  it('uses the ledger sign rule and does not sum cached wallet balances', async () => {
    const rows = [
      { type: WalletLedgerType.CREDIT_FUND, amount: 1000 },
      { type: WalletLedgerType.DEBIT_PURCHASE, amount: 250.5 },
      { type: WalletLedgerType.CREDIT_REFUND, amount: 50 },
      { type: WalletLedgerType.ADJUST, amount: 10 },
    ];
    const expected = ledgerBalanceFromRows(rows);
    expect(expected).toBe(789.5);

    const queryRaw = jest.fn(async () => [{ total: expected }]);
    const aggregate = jest.fn();
    const prisma = {
      $queryRaw: queryRaw,
      wallet: {
        count: jest.fn(async () => 4),
        aggregate,
      },
    };
    const service = new WalletService(
      prisma as never,
      {} as never,
      { get: () => undefined } as never,
      {} as never,
    );

    await expect(service.getPlatformWalletBalance()).resolves.toEqual({
      totalWalletBalance: 789.5,
      currency: 'NGN',
      userCount: 4,
    });
    expect(aggregate).not.toHaveBeenCalled();
    const sql = String(queryRaw.mock.calls[0]?.[0] ?? '');
    expect(sql).toContain('WalletLedger');
    expect(sql).toContain('CREDIT%');
  });
});
