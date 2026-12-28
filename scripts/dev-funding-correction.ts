/**
 * DEV funding correction. Reverses LIVE-owned deposits that were credited to a
 * DEV wallet. Never edits or deletes existing ledger rows.
 *
 * AUDIT (read-only, default):
 *   PAYMENT_ENVIRONMENT=development npx ts-node --transpile-only scripts/dev-funding-correction.ts audit \
 *     --wallet-id a21730e5-ca8f-45ff-bf65-14cd331dc8b7 --refs pp_b42c47e1b5abe750a0396f82745555debdaa5375
 *
 * EXECUTE (after the migration, with written approval):
 *   PAYMENT_ENVIRONMENT=development npx ts-node --transpile-only scripts/dev-funding-correction.ts execute \
 *     --wallet-id a21730e5-ca8f-45ff-bf65-14cd331dc8b7 --refs pp_b42c47e1b5abe750a0396f82745555debdaa5375 \
 *     --expect-before 2984.92 --expect-after 995.92 --approved-by "<name, date>"
 */
import 'dotenv/config';
import { PaymentEnvironment, PrismaClient } from '@prisma/client';
import {
  FundingReversalError,
  reverseFundingCredit,
} from '../src/wallet/funding/funding-reversal';

const prisma = new PrismaClient();
const money = (v: unknown) => Math.round(Number(v ?? 0) * 100) / 100;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function requireDevelopment() {
  const env = String(process.env.PAYMENT_ENVIRONMENT || '').toLowerCase();
  const url = String(process.env.DATABASE_URL || '');
  if (env !== 'development') {
    throw new Error(
      `Refusing to run: PAYMENT_ENVIRONMENT is "${env || 'unset'}". This script is for the DEV database only.`,
    );
  }
  if (
    /credinet\.net/i.test(url) ||
    /credinet\.net/i.test(String(process.env.PUBLIC_API_URL || ''))
  ) {
    throw new Error('Refusing to run: this looks like the LIVE database.');
  }
  console.log(`Database: ${url.replace(/\/\/[^@]*@/, '//***@')}`);
}

function inputs() {
  const walletId = arg('wallet-id');
  const refs = (arg('refs') || '')
    .split(',')
    .map((r) => r.trim())
    .filter(Boolean);
  if (!walletId || !refs.length) {
    throw new Error('Pass --wallet-id and --refs');
  }
  return { walletId, refs };
}

async function audit() {
  requireDevelopment();
  const { walletId, refs } = inputs();
  const wallet = await prisma.$queryRawUnsafe<any[]>(
    `SELECT w."id", w."userId", u."email", w."externalRef", w."balance"
       FROM "Wallet" w JOIN "User" u ON u."id" = w."userId" WHERE w."id" = $1`,
    walletId,
  );
  if (wallet.length !== 1) {
    throw new Error(`Wallet ${walletId} not found`);
  }
  const rows = await prisma.$queryRawUnsafe<any[]>(
    'SELECT * FROM "WalletLedger" WHERE "walletId" = $1 ORDER BY "createdAt"',
    walletId,
  );
  const ledgerSum = money(
    rows.reduce(
      (s, r) =>
        s + (String(r.type).startsWith('CREDIT') ? 1 : -1) * money(r.amount),
      0,
    ),
  );
  const targets = rows.filter((r) => refs.includes(r.vtugateEventRef));
  const missing = refs.filter(
    (ref) => !targets.some((t) => t.vtugateEventRef === ref),
  );
  const reversals = rows.filter(
    (r) => String(r.type) === 'DEBIT_FUND_REVERSAL',
  );
  const total = money(targets.reduce((s, r) => s + money(r.amount), 0));
  const lastTarget = targets.length
    ? Math.max(...targets.map((t) => new Date(t.createdAt).getTime()))
    : 0;
  const spentAfter = rows.filter(
    (r) =>
      r.type === 'DEBIT_PURCHASE' &&
      new Date(r.createdAt).getTime() > lastTarget,
  );

  console.table(
    wallet.map((w) => ({ ...w, balance: money(w.balance), ledgerSum })),
  );
  console.table(
    targets.map((t) => ({
      ref: t.vtugateEventRef,
      type: t.type,
      amount: money(t.amount),
      creditedAt: t.createdAt,
      note: t.note,
      alreadyReversed: reversals.some((r) => r.reversesLedgerId === t.id),
    })),
  );
  console.table([
    {
      refsFound: targets.length,
      refsMissing: missing.join(',') || 'none',
      allAreFundingCredits: targets.every((t) => t.type === 'CREDIT_FUND'),
      reversalTotal: total,
      balanceNow: money(wallet[0].balance),
      projectedBalance: money(money(wallet[0].balance) - total),
      purchasesAfterLastTarget: spentAfter.length,
      balanceMatchesLedger: money(wallet[0].balance) === ledgerSum,
    },
  ]);
}

async function execute() {
  requireDevelopment();
  const { walletId, refs } = inputs();
  const before = Number(arg('expect-before'));
  const after = Number(arg('expect-after'));
  const approvedBy = arg('approved-by');
  const reason =
    arg('reason') || 'Deposit was made in the LIVE environment, not DEV';
  if (!Number.isFinite(before) || !Number.isFinite(after) || !approvedBy) {
    throw new Error(
      'execute needs --expect-before --expect-after --approved-by',
    );
  }
  const results = await prisma.$transaction(
    async (tx) => {
      const wallet = await tx.wallet.findUnique({ where: { id: walletId } });
      if (!wallet) {
        throw new Error(`Wallet ${walletId} not found`);
      }
      if (money(wallet.balance) !== money(before)) {
        throw new Error(
          `Balance is ${money(wallet.balance)}, expected ${money(before)}. Nothing changed.`,
        );
      }
      const done = [];
      for (const providerRef of refs) {
        done.push(
          await reverseFundingCredit(tx, {
            providerRef,
            reason,
            approvedBy,
            environment: PaymentEnvironment.DEVELOPMENT,
            expectedWalletId: walletId,
          }),
        );
      }
      const final = await tx.wallet.findUnique({ where: { id: walletId } });
      if (money(final?.balance) !== money(after)) {
        throw new Error(
          `Final balance would be ${money(final?.balance)}, expected ${money(after)}. Rolled back.`,
        );
      }
      return done;
    },
    { timeout: 30000 },
  );
  console.table(results);
}

(process.argv[2] === 'execute' ? execute() : audit())
  .catch((err) => {
    console.error(
      err instanceof FundingReversalError
        ? `${err.code}: ${err.message}`
        : err instanceof Error
          ? err.message
          : err,
    );
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
