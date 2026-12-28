/* eslint-disable @typescript-eslint/no-redundant-type-constituents */
import { WalletLedgerType } from '@prisma/client';

export const FAILED_VTUGATE_CABLE_REFERENCE = 'tx_1791778832515';
export const FALSE_REFUND_NOTE =
  /Provide transaction_id or external_reference/i;
export const CLAWBACK_NOTE = /Reverse false refund/i;
export const RESTORE_CLAWBACK_NOTE = /Restore after incorrect clawback/i;

export function roundMoney(value: number): number {
  return Math.round(Number(value || 0) * 100) / 100;
}

export function ledgerSignedDelta(
  type: WalletLedgerType | string,
  amount: number,
): number {
  const n = roundMoney(amount);
  return String(type).startsWith('CREDIT') ? n : -n;
}

export function ledgerBalanceFromRows(
  rows: Array<{ type: WalletLedgerType | string; amount: number }>,
): number {
  return roundMoney(
    rows.reduce((sum, row) => sum + ledgerSignedDelta(row.type, row.amount), 0),
  );
}

/** One net wallet refund: extra CREDIT_REFUND rows after matching clawbacks. */
export function hasNetWalletRefund(
  creditRefundCount: number,
  clawbackCount: number,
): boolean {
  return creditRefundCount > clawbackCount;
}

export function isFalseReconcilerRefundNote(note?: string | null): boolean {
  return FALSE_REFUND_NOTE.test(String(note || ''));
}

export function isClawbackAdjustNote(note?: string | null): boolean {
  return CLAWBACK_NOTE.test(String(note || ''));
}

export function isCustomerVisibleLedgerRow(row: {
  type: WalletLedgerType | string;
  note?: string | null;
}): boolean {
  if (row.type === WalletLedgerType.ADJUST) {
    return false;
  }
  const note = String(row.note || '');
  if (
    row.type === WalletLedgerType.CREDIT_REFUND &&
    (isFalseReconcilerRefundNote(note) || RESTORE_CLAWBACK_NOTE.test(note))
  ) {
    return false;
  }
  return true;
}

/** Prisma WHERE for customer wallet history. ADJUST is never customer-facing. */
export function customerVisibleLedgerWhere(userId: string) {
  return {
    userId,
    type: { not: WalletLedgerType.ADJUST },
    NOT: [
      {
        type: WalletLedgerType.CREDIT_REFUND,
        note: { contains: 'Provide transaction_id or external_reference' },
      },
      {
        type: WalletLedgerType.CREDIT_REFUND,
        note: { contains: 'Restore after incorrect clawback' },
      },
    ],
  };
}

export function ledgerPageParams(page?: number, limit?: number) {
  const take = Math.min(Math.max(Number(limit) || 10, 1), 100);
  const current = Math.max(Number(page) || 1, 1);
  return {
    page: current,
    limit: take,
    skip: (current - 1) * take,
    take,
  };
}

export function ledgerDirection(
  type: WalletLedgerType | string,
): 'credit' | 'debit' {
  return String(type).startsWith('CREDIT') ? 'credit' : 'debit';
}

export function ledgerRowStatus(
  type: WalletLedgerType | string,
  purchaseStatus?: string | null,
  reversed = false,
): string {
  if (type === WalletLedgerType.CREDIT_FUND) {
    return reversed ? 'REVERSED' : 'SUCCESS';
  }
  if (type === WalletLedgerType.DEBIT_FUND_REVERSAL) {
    return 'SUCCESS';
  }
  if (type === WalletLedgerType.CREDIT_REFUND) {
    return 'REFUNDED';
  }
  return purchaseStatus || 'SUCCESS';
}

// eslint-disable-next-line @typescript-eslint/no-redundant-type-constituents
export function customerLedgerLabel(type: WalletLedgerType | string): string {
  switch (type) {
    case WalletLedgerType.CREDIT_FUND:
      return 'WALLET FUNDING';
    case WalletLedgerType.DEBIT_PURCHASE:
      return 'DEBIT PURCHASE';
    case WalletLedgerType.CREDIT_REFUND:
      return 'REFUND';
    case WalletLedgerType.DEBIT_FUND_REVERSAL:
      return 'WALLET FUNDING REVERSAL';
    default:
      return String(type).replaceAll('_', ' ');
  }
}

export function shouldRestoreClawedRefund(params: {
  reference?: string | null;
  refundNotes: Array<string | null | undefined>;
}): boolean {
  if (params.reference === FAILED_VTUGATE_CABLE_REFERENCE) {
    return true;
  }
  return params.refundNotes.some((note) => !isFalseReconcilerRefundNote(note));
}
