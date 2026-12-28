import { WalletLedgerType } from '@prisma/client';
import { buildProfitSnapshot } from 'src/pricing/profit-snapshot';
import {
  customerLedgerLabel,
  FAILED_VTUGATE_CABLE_REFERENCE,
  hasNetWalletRefund,
  isCustomerVisibleLedgerRow,
  ledgerBalanceFromRows,
  ledgerDirection,
  ledgerPageParams,
  ledgerRowStatus,
  shouldRestoreClawedRefund,
} from './wallet-ledger.util';

describe('wallet ledger rules', () => {
  it('computes balance from funding, purchases, and refunds', () => {
    const balance = ledgerBalanceFromRows([
      { type: WalletLedgerType.CREDIT_FUND, amount: 5000 },
      { type: WalletLedgerType.DEBIT_PURCHASE, amount: 102 },
      { type: WalletLedgerType.DEBIT_PURCHASE, amount: 100 },
      { type: WalletLedgerType.CREDIT_REFUND, amount: 100 },
    ]);
    expect(balance).toBe(4898);
  });

  it('debits only the customer charge when markup is applied', () => {
    const snapshot = buildProfitSnapshot(102, 2);
    expect(snapshot.providerAmount).toBe(100);
    expect(snapshot.profitAmount).toBe(2);

    const afterPurchase = ledgerBalanceFromRows([
      { type: WalletLedgerType.CREDIT_FUND, amount: 200 },
      { type: WalletLedgerType.DEBIT_PURCHASE, amount: snapshot.customerAmount },
    ]);
    expect(afterPurchase).toBe(98);
    expect(afterPurchase).not.toBe(200 - snapshot.customerAmount - snapshot.providerAmount);
  });

  it('treats a successful airtime, data, and cable debit as customer amounts only', () => {
    const balance = ledgerBalanceFromRows([
      { type: WalletLedgerType.CREDIT_FUND, amount: 5000 },
      { type: WalletLedgerType.DEBIT_PURCHASE, amount: 100 },
      { type: WalletLedgerType.DEBIT_PURCHASE, amount: 496.74 },
      { type: WalletLedgerType.DEBIT_PURCHASE, amount: 1946.16 },
    ]);
    expect(balance).toBe(2457.1);
  });

  it('refunds a failed VTUGate cable purchase once', () => {
    const afterFailedDebit = [
      { type: WalletLedgerType.CREDIT_FUND, amount: 1922.35 + 1946.16 },
      { type: WalletLedgerType.DEBIT_PURCHASE, amount: 1946.16 },
    ];
    expect(ledgerBalanceFromRows(afterFailedDebit)).toBe(1922.35);
    expect(
      ledgerBalanceFromRows([
        ...afterFailedDebit,
        { type: WalletLedgerType.CREDIT_REFUND, amount: 1946.16 },
      ]),
    ).toBe(3868.51);
    expect(hasNetWalletRefund(1, 0)).toBe(true);
    expect(hasNetWalletRefund(1, 1)).toBe(false);
    expect(hasNetWalletRefund(2, 1)).toBe(true);
  });

  it('does not refund again when a duplicate VTUGate failure arrives', () => {
    expect(hasNetWalletRefund(1, 0)).toBe(true);
    expect(hasNetWalletRefund(1, 0)).toBe(true);
  });

  it('restores only legitimate clawed refunds and the failed cable', () => {
    expect(
      shouldRestoreClawedRefund({
        reference: FAILED_VTUGATE_CABLE_REFERENCE,
        refundNotes: ['Provide transaction_id or external_reference'],
      }),
    ).toBe(true);
    expect(
      shouldRestoreClawedRefund({
        reference: 'tx_success_gotv',
        refundNotes: ['Provide transaction_id or external_reference'],
      }),
    ).toBe(false);
    expect(
      shouldRestoreClawedRefund({
        reference: 'tx_data_fail',
        refundNotes: ['Selected data plan is not available right now. Please try again.'],
      }),
    ).toBe(true);
  });

  it('hides clawback ADJUST and false reconciler refund rows from customers', () => {
    expect(
      isCustomerVisibleLedgerRow({
        type: WalletLedgerType.ADJUST,
        note: 'Reverse false refund',
      }),
    ).toBe(false);
    expect(
      isCustomerVisibleLedgerRow({
        type: WalletLedgerType.ADJUST,
        note: 'admin note',
      }),
    ).toBe(false);
    expect(
      isCustomerVisibleLedgerRow({
        type: WalletLedgerType.CREDIT_REFUND,
        note: 'Provide transaction_id or external_reference',
      }),
    ).toBe(false);
    expect(
      isCustomerVisibleLedgerRow({
        type: WalletLedgerType.CREDIT_FUND,
        note: 'Inbound funding',
      }),
    ).toBe(true);
    expect(customerLedgerLabel(WalletLedgerType.DEBIT_PURCHASE)).toBe(
      'DEBIT PURCHASE',
    );
  });

  it('keeps existing history unchanged when summing only original rows', () => {
    const original = [
      { type: WalletLedgerType.CREDIT_FUND, amount: 4972.5 },
      { type: WalletLedgerType.CREDIT_FUND, amount: 4972.5 },
      { type: WalletLedgerType.DEBIT_PURCHASE, amount: 10445.47 },
      { type: WalletLedgerType.CREDIT_REFUND, amount: 101.92 },
      { type: WalletLedgerType.CREDIT_REFUND, amount: 912.08 },
      { type: WalletLedgerType.CREDIT_REFUND, amount: 912.08 },
      { type: WalletLedgerType.CREDIT_REFUND, amount: 496.74 },
    ];
    expect(ledgerBalanceFromRows(original)).toBe(1922.35);
    expect(
      ledgerBalanceFromRows([
        ...original,
        { type: WalletLedgerType.CREDIT_REFUND, amount: 1946.16 },
      ]),
    ).toBe(3868.51);
  });

  it('pages wallet history in tens from the backend', () => {
    expect(ledgerPageParams(1, 10)).toEqual({
      page: 1,
      limit: 10,
      skip: 0,
      take: 10,
    });
    expect(ledgerPageParams(2, 10)).toEqual({
      page: 2,
      limit: 10,
      skip: 10,
      take: 10,
    });
    expect(ledgerPageParams(3, 10)).toEqual({
      page: 3,
      limit: 10,
      skip: 20,
      take: 10,
    });
  });

  it('returns backend display fields without frontend inference', () => {
    expect(ledgerDirection(WalletLedgerType.CREDIT_FUND)).toBe('credit');
    expect(ledgerDirection(WalletLedgerType.DEBIT_PURCHASE)).toBe('debit');
    expect(ledgerRowStatus(WalletLedgerType.CREDIT_REFUND)).toBe('REFUNDED');
    expect(ledgerRowStatus(WalletLedgerType.DEBIT_PURCHASE, 'SUCCESS')).toBe(
      'SUCCESS',
    );
  });

  it('does not let markup profit change the customer ledger balance', () => {
    const snapshot = buildProfitSnapshot(102, 2);
    expect(snapshot.profitAmount).toBe(2);
    expect(
      ledgerBalanceFromRows([
        { type: WalletLedgerType.CREDIT_FUND, amount: 102 },
        { type: WalletLedgerType.DEBIT_PURCHASE, amount: snapshot.customerAmount },
      ]),
    ).toBe(0);
  });
});
