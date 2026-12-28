import { PrismaClient, WalletLedgerType } from '@prisma/client';
import { ledgerBalanceFromRows } from '../src/wallet/wallet-ledger.util';

const prisma = new PrismaClient();
const AFFECTED_USER_ID = 'fcbafd1f-d64c-4b5d-8d82-1498dfc24366';
const DRY_RUN = process.env.DRY_RUN === '1';

function money(value: unknown) {
  return Number(value ?? 0);
}

async function main() {
  const incorrect = await prisma.walletLedger.findMany({
    where: {
      userId: AFFECTED_USER_ID,
      OR: [
        { type: WalletLedgerType.ADJUST },
        {
          type: WalletLedgerType.CREDIT_REFUND,
          note: { contains: 'Provide transaction_id or external_reference' },
        },
        {
          type: WalletLedgerType.CREDIT_REFUND,
          note: { contains: 'Restore after incorrect clawback' },
        },
      ],
    },
    orderBy: { createdAt: 'asc' },
  });

  const keep = await prisma.walletLedger.findMany({
    where: {
      userId: AFFECTED_USER_ID,
      NOT: { id: { in: incorrect.map((row) => row.id) } },
    },
    select: { type: true, amount: true, note: true },
  });
  const projected = ledgerBalanceFromRows(
    keep.map((row) => ({ type: row.type, amount: money(row.amount) })),
  );

  console.log(DRY_RUN ? 'DRY RUN' : 'APPLYING', {
    incorrectRows: incorrect.length,
    keepRows: keep.length,
    projectedBalance: projected,
    byType: incorrect.reduce(
      (acc, row) => {
        acc[row.type] = (acc[row.type] || 0) + 1;
        return acc;
      },
      {} as Record<string, number>,
    ),
  });
  for (const row of incorrect) {
    console.log({
      id: row.id,
      type: row.type,
      amount: money(row.amount),
      note: row.note,
      transactionId: row.transactionId,
    });
  }

  if (DRY_RUN) {
    return;
  }

  const deleted = await prisma.walletLedger.deleteMany({
    where: { id: { in: incorrect.map((row) => row.id) } },
  });
  await prisma.wallet.updateMany({
    where: { userId: AFFECTED_USER_ID },
    data: { balance: projected },
  });
  console.log('removed incorrect ledger rows', {
    deleted: deleted.count,
    balance: projected,
  });
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
