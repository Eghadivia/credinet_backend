import { PrismaClient, WalletLedgerType } from '@prisma/client';
import {
  FAILED_VTUGATE_CABLE_REFERENCE,
  hasNetWalletRefund,
  isFalseReconcilerRefundNote,
  ledgerBalanceFromRows,
  shouldRestoreClawedRefund,
} from '../src/wallet/wallet-ledger.util';

const prisma = new PrismaClient();

/** Oscar CrediNet wallet that received the false-refund clawbacks. */
const AFFECTED_USER_ID = 'fcbafd1f-d64c-4b5d-8d82-1498dfc24366';
const DRY_RUN = process.env.DRY_RUN === '1';

function money(value: unknown) {
  return Number(value ?? 0);
}

async function main() {
  const clawbacks = await prisma.walletLedger.findMany({
    where: {
      userId: AFFECTED_USER_ID,
      type: WalletLedgerType.ADJUST,
      note: { contains: 'Reverse false refund' },
    },
    orderBy: { createdAt: 'asc' },
  });
  console.log(
    DRY_RUN ? 'DRY RUN — no writes' : 'APPLYING wallet repair',
    { clawbacks: clawbacks.length },
  );
  const touched = new Set<string>();

  for (const clawback of clawbacks) {
    if (!clawback.transactionId) continue;
    const tx = await prisma.transaction.findUnique({
      where: { id: clawback.transactionId },
    });
    const refunds = await prisma.walletLedger.findMany({
      where: {
        transactionId: clawback.transactionId,
        type: WalletLedgerType.CREDIT_REFUND,
      },
    });
    if (
      !shouldRestoreClawedRefund({
        reference: tx?.reference,
        refundNotes: refunds.map((row) => row.note),
      })
    ) {
      continue;
    }

    const credits = refunds.length;
    const clawbackCount = await prisma.walletLedger.count({
      where: {
        transactionId: clawback.transactionId,
        type: WalletLedgerType.ADJUST,
        note: { contains: 'false refund' },
      },
    });
    if (hasNetWalletRefund(credits, clawbackCount)) {
      continue;
    }

    const isFailedCable = tx?.reference === FAILED_VTUGATE_CABLE_REFERENCE;
    const reason = isFailedCable
      ? 'VTUGate reported this cable purchase as failed'
      : refunds.find((row) => !isFalseReconcilerRefundNote(row.note))?.note ||
        'Restore refund after incorrect clawback';
    const amount = money(clawback.amount);
    console.log('would restore', {
      reference: tx?.reference,
      type: tx?.type,
      amount,
      reason,
      isFailedCable,
    });
    if (DRY_RUN) {
      continue;
    }
    const wallet = await prisma.wallet.findUnique({
      where: { userId: clawback.userId },
    });
    if (!wallet) continue;
    const after = await prisma.wallet.update({
      where: { id: wallet.id },
      data: { balance: { increment: amount } },
    });
    await prisma.walletLedger.create({
      data: {
        walletId: wallet.id,
        userId: clawback.userId,
        type: WalletLedgerType.CREDIT_REFUND,
        amount,
        balanceAfter: after.balance,
        transactionId: clawback.transactionId,
        note: isFailedCable
          ? 'VTUGate reported this cable purchase as failed'
          : `Restore after incorrect clawback: ${reason}`,
      },
    });
    if (tx) {
      await prisma.transaction.update({
        where: { id: tx.id },
        data: {
          status: 'REFUNDED',
          failureReason: reason,
          profitAmount: null,
        },
      });
    }
    touched.add(clawback.userId);
    console.log('restored', {
      userId: clawback.userId,
      reference: tx?.reference,
      amount,
      reason,
    });
  }

  if (DRY_RUN) {
    return;
  }

  for (const userId of touched) {
    const rows = await prisma.walletLedger.findMany({
      where: { userId },
      select: { type: true, amount: true },
    });
    const balance = ledgerBalanceFromRows(
      rows.map((row) => ({ type: row.type, amount: money(row.amount) })),
    );
    await prisma.wallet.updateMany({
      where: { userId },
      data: { balance },
    });
    console.log('synced balance', { userId, balance });
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
