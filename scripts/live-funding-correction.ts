/**
 * LIVE funding correction: audit (read-only, default) and approved reversal.
 *
 * AUDIT (read-only; works before or after the migration):
 *   npx ts-node --transpile-only scripts/live-funding-correction.ts audit \
 *     --external-ref cfd3abdf-f6e0-4f10-bc3b-8078c5f81a25 --genuine pp_b42c47e1b5abe750a0396f82745555debdaa5375
 *   (or --user-email someone@example.com)
 *
 * HEALTH (read-only; every wallet):
 *   npx ts-node --transpile-only scripts/live-funding-correction.ts health
 *
 * REFS AUDIT (read-only; checks named references across every wallet):
 *   npx ts-node --transpile-only scripts/live-funding-correction.ts refs \
 *     --dev-refs pp_a,pp_b,pp_c,pp_d --live-refs pp_e
 *
 * EXECUTE (after the migration and only with written approval):
 *   npx ts-node --transpile-only scripts/live-funding-correction.ts execute \
 *     --wallet-id <id> --refs pp_a,pp_b,pp_c,pp_d \
 *     --expect-before 16129.50 --expect-after 1212.00 \
 *     --approved-by "<name, date>" --reason "Deposit was made in the DEV environment, not LIVE" \
 *     --live-db-host <LIVE RDS hostname>
 *   (or set LIVE_DATABASE_HOST). Execute refuses to run unless the host in
 *   DATABASE_URL equals that hostname and PAYMENT_ENVIRONMENT=production.
 *
 * Execute runs every reversal in ONE database transaction and rolls back
 * unless the final balance equals --expect-after. It never deletes or edits
 * existing ledger rows.
 */
import 'dotenv/config';
import axios from 'axios';
import { PaymentEnvironment, PrismaClient } from '@prisma/client';
import {
  FundingReversalError,
  reverseFundingCredit,
} from '../src/wallet/funding/funding-reversal';
import { assertLiveDatabase } from '../src/wallet/funding/live-db-guard';

const prisma = new PrismaClient();

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

const money = (v: unknown) => Math.round(Number(v ?? 0) * 100) / 100;
const iso = (v: unknown) =>
  v ? new Date(v as string | number | Date).toISOString() : '';

function requireProduction() {
  const env = String(process.env.PAYMENT_ENVIRONMENT || '').toLowerCase();
  if (env !== 'production') {
    throw new Error(
      `Refusing to run: PAYMENT_ENVIRONMENT is "${env || 'unset'}". This script is for the LIVE database only.`,
    );
  }
  const db = String(process.env.DATABASE_URL || '').replace(
    /\/\/[^@]*@/,
    '//***@',
  );
  console.log(`Database: ${db}`);
}

async function vtugateHistory(): Promise<Map<string, Record<string, unknown>>> {
  const key = process.env.VTUGATE_API_KEY;
  const base = process.env.VTUGATE_BASE_URL || 'https://api.vtugate.com';
  const out = new Map<string, Record<string, unknown>>();
  if (!key) {
    return out;
  }
  for (let page = 1; page <= 10; page += 1) {
    const res = await axios.post(
      `${base}/api/v1/customers/funding-history`,
      new URLSearchParams({ page: String(page), limit: '50' }),
      { headers: { Authorization: `Bearer ${key}` }, timeout: 20000 },
    );
    const rows = Array.isArray(res.data?.data) ? res.data.data : [];
    for (const r of rows) {
      out.set(String(r.ref_no ?? r.ref), r);
    }
    if (!res.data?.pagination?.has_next) {
      break;
    }
  }
  return out;
}

async function audit() {
  requireProduction();
  const externalRef = arg('external-ref');
  const email = arg('user-email');
  const genuine = arg('genuine');
  if (!externalRef && !email) {
    throw new Error('Pass --external-ref or --user-email');
  }

  const wallets = await prisma.$queryRawUnsafe<any[]>(
    `SELECT w."id", w."userId", w."externalRef", w."balance", w."createdAt", w."updatedAt", w."accounts",
            u."email", u."createdAt" AS "userCreatedAt"
       FROM "Wallet" w JOIN "User" u ON u."id" = w."userId"
      WHERE ${externalRef ? 'w."externalRef" = $1' : 'lower(u."email") = lower($1)'}`,
    externalRef ?? email,
  );
  if (wallets.length !== 1) {
    throw new Error(`Expected exactly one wallet, found ${wallets.length}`);
  }
  const w = wallets[0];
  const ledger = await prisma.$queryRawUnsafe<any[]>(
    `SELECT l.*, t."reference" AS "txReference", t."status" AS "txStatus", t."type" AS "txType"
       FROM "WalletLedger" l LEFT JOIN "Transaction" t ON t."id" = l."transactionId"
      WHERE l."walletId" = $1 ORDER BY l."createdAt"`,
    w.id,
  );
  const history = await vtugateHistory().catch((e) => {
    console.warn(`VTUGate history unavailable: ${e.message}`);
    return new Map<string, Record<string, unknown>>();
  });

  console.log('\n=== Wallet ===');
  console.table([
    {
      userId: w.userId,
      email: w.email,
      userCreatedAt: w.userCreatedAt,
      walletId: w.id,
      externalRef: w.externalRef,
      refIsUserId: w.externalRef === w.userId,
      walletCreatedAt: w.createdAt,
      balance: money(w.balance),
      accounts: (w.accounts || []).map((a: any) => a.acctNum).join(', '),
    },
  ]);

  console.log('\n=== Funding credits vs VTUGate ===');
  const credits = ledger.filter((l) => l.type === 'CREDIT_FUND');
  const reversals = ledger.filter((l) => l.type === 'DEBIT_FUND_REVERSAL');
  console.table(
    credits.map((l) => {
      const v = history.get(l.vtugateEventRef);
      const reversed = reversals.find((r) => r.reversesLedgerId === l.id);
      return {
        ref: l.vtugateEventRef,
        amount: money(l.amount),
        creditedAt: l.createdAt,
        note: l.note,
        vtugateDate: v?.date ?? 'not in VTUGate history',
        vtugateExternalRef: v?.external_ref ?? '',
        vtugateAmount: v?.amount ?? '',
        predatesWallet: v?.date
          ? new Date(`${String(v.date as string).replace(' ', 'T')}Z`) <
            new Date(w.createdAt)
          : '',
        genuine: genuine ? l.vtugateEventRef === genuine : '',
        alreadyReversed: Boolean(reversed),
      };
    }),
  );

  console.log('\n=== Purchases and other rows ===');
  console.table(
    ledger
      .filter((l) => l.type !== 'CREDIT_FUND')
      .map((l) => ({
        type: l.type,
        amount: money(l.amount),
        txReference: l.txReference,
        txType: l.txType,
        txStatus: l.txStatus,
        note: l.note,
        at: l.createdAt,
      })),
  );

  const signed = ledger.reduce(
    (s, l) =>
      s + (String(l.type).startsWith('CREDIT') ? 1 : -1) * money(l.amount),
    0,
  );
  const toReverse = credits.filter(
    (l) =>
      l.vtugateEventRef !== genuine &&
      !reversals.some((r) => r.reversesLedgerId === l.id),
  );
  const reverseTotal = money(
    toReverse.reduce((s, l) => s + money(l.amount), 0),
  );
  console.log('\n=== Totals ===');
  console.table([
    {
      walletBalance: money(w.balance),
      ledgerBalance: money(signed),
      matches: money(w.balance) === money(signed),
      proposedReversals: toReverse.length,
      proposedReversalTotal: reverseTotal,
      projectedBalance: money(money(w.balance) - reverseTotal),
      spentBeyondGenuine: money(
        ledger
          .filter((l) => l.type === 'DEBIT_PURCHASE')
          .reduce((s, l) => s + money(l.amount), 0) -
          credits
            .filter((l) => l.vtugateEventRef === genuine)
            .reduce((s, l) => s + money(l.amount), 0),
      ),
    },
  ]);
  console.log(
    `Proposed refs: ${toReverse.map((l) => l.vtugateEventRef).join(',')}`,
  );

  console.log('\n=== Other wallets that may be affected ===');
  // Credits from the sync job for a ref that is not the user's own id, or
  // credits whose VTUGate date is before the wallet existed.
  const others = await prisma.$queryRawUnsafe<any[]>(
    `SELECT w."id" AS "walletId", w."userId", u."email", w."externalRef", w."createdAt" AS "walletCreatedAt",
            count(*)::int AS "credits", sum(l."amount") AS "total"
       FROM "WalletLedger" l JOIN "Wallet" w ON w."id" = l."walletId" JOIN "User" u ON u."id" = w."userId"
      WHERE l."type" = 'CREDIT_FUND' AND l."vtugateEventRef" IS NOT NULL
        AND (w."externalRef" <> w."userId" OR l."note" = 'Reconciled from funding-history')
        AND w."id" <> $1
      GROUP BY w."id", w."userId", u."email", w."externalRef", w."createdAt"`,
    w.id,
  );
  const flagged = [];
  for (const o of others) {
    const rows = await prisma.$queryRawUnsafe<any[]>(
      'SELECT "vtugateEventRef", "amount" FROM "WalletLedger" WHERE "walletId" = $1 AND "type" = \'CREDIT_FUND\' AND "vtugateEventRef" IS NOT NULL',
      o.walletId,
    );
    const predating = rows.filter((r) => {
      const v = history.get(r.vtugateEventRef);
      return (
        v?.date &&
        new Date(`${String(v.date as string).replace(' ', 'T')}Z`) <
          new Date(o.walletCreatedAt)
      );
    });
    flagged.push({
      ...o,
      total: money(o.total),
      refIsUserId: o.externalRef === o.userId,
      creditsPredatingWallet: predating.length,
      predatingTotal: money(predating.reduce((s, r) => s + money(r.amount), 0)),
    });
  }
  console.table(flagged.length ? flagged : [{ result: 'none found' }]);
}

/**
 * Read-only check of specific funding references across the whole database.
 * Only SELECT queries and a VTUGate history read. Works before or after the
 * funding-isolation migration.
 */
async function auditRefs() {
  requireProduction();
  const split = (v?: string) =>
    (v || '')
      .split(',')
      .map((r) => r.trim())
      .filter(Boolean);
  const devRefs = split(arg('dev-refs'));
  const liveRefs = split(arg('live-refs'));
  const refs = [...new Set([...split(arg('refs')), ...devRefs, ...liveRefs])];
  if (!refs.length) {
    throw new Error('Pass --refs, --dev-refs and/or --live-refs');
  }

  const has = async (table: string) =>
    (
      await prisma.$queryRawUnsafe<any[]>(
        `SELECT to_regclass('public."${table}"') IS NOT NULL AS "ok"`,
      )
    )[0]?.ok === true;
  const col = async (table: string, column: string) =>
    (
      await prisma.$queryRawUnsafe<any[]>(
        'SELECT 1 FROM information_schema.columns WHERE table_name = $1 AND column_name = $2',
        table,
        column,
      )
    ).length > 0;
  const migrated =
    (await has('FundingEvent')) &&
    (await col('WalletLedger', 'reversesLedgerId'));
  console.log(
    `Funding-isolation migration applied: ${migrated ? 'yes' : 'NO (FundingEvent / reversal columns missing)'}`,
  );

  const history = await vtugateHistory().catch((e) => {
    console.warn(`VTUGate history unavailable: ${e.message}`);
    return new Map<string, Record<string, unknown>>();
  });

  const report: Record<string, unknown>[] = [];
  const walletIds = new Set<string>();
  for (const ref of refs) {
    // Rows linked by the unique ref column, plus any row that mentions the
    // ref in its note (catches a second credit stored without the ref).
    const rows = await prisma.$queryRawUnsafe<any[]>(
      `SELECT l."id", l."walletId", l."userId", l."type", l."amount", l."createdAt", l."note",
              l."vtugateEventRef", u."email", w."externalRef", w."balance", w."createdAt" AS "walletCreatedAt"
              ${migrated ? ', w."externalRefOrigin"' : ''}
         FROM "WalletLedger" l
         LEFT JOIN "Wallet" w ON w."id" = l."walletId"
         LEFT JOIN "User" u ON u."id" = l."userId"
        WHERE l."vtugateEventRef" = $1 OR l."note" LIKE '%' || $1 || '%'
        ORDER BY l."createdAt"`,
      ref,
    );
    const credits = rows.filter((r) => r.type === 'CREDIT_FUND');
    const reversals = migrated
      ? await prisma.$queryRawUnsafe<any[]>(
          `SELECT "id", "amount", "createdAt" FROM "WalletLedger"
            WHERE "type"::text = 'DEBIT_FUND_REVERSAL' AND "reversesLedgerId" = ANY($1::text[])`,
          credits.map((c) => c.id),
        )
      : [];
    const event = migrated
      ? (
          await prisma.$queryRawUnsafe<any[]>(
            'SELECT "status", "source", "environment", "reason" FROM "FundingEvent" WHERE "provider" = \'vtugate\' AND "providerRef" = $1',
            ref,
          )
        )[0]
      : undefined;
    const v = history.get(ref);
    const first = credits[0];
    if (first?.walletId) {
      walletIds.add(first.walletId);
    }
    const predatesWallet =
      v?.date && first?.walletCreatedAt
        ? new Date(`${String(v.date as string).replace(' ', 'T')}Z`) <
          new Date(first.walletCreatedAt)
        : null;
    // applyFundingEvent treats a ref as a duplicate when it is in
    // FundingEvent or already on a ledger row, so reconcile never re-credits it.
    const reconcileSkips = Boolean(event) || credits.length > 0;
    report.push({
      ref: `${ref.slice(0, 12)}…`,
      inLiveLedger: credits.length > 0,
      timesCredited: credits.length,
      walletId: first?.walletId ?? '',
      customerEmail: first?.email ?? '',
      walletExternalRef: first?.externalRef ?? '',
      walletOrigin: first?.externalRefOrigin ?? '',
      ledgerAmount: credits.length ? money(first.amount) : '',
      creditedAt: iso(first?.createdAt),
      creditNote: first?.note ?? '',
      vtugateDate: v?.date ?? 'not in VTUGate history',
      vtugateAmount: v?.amount ?? '',
      vtugateExternalRef: v?.external_ref ?? '',
      predatesLiveWallet: predatesWallet ?? '',
      owner: devRefs.includes(ref)
        ? 'DEV (confirmed)'
        : liveRefs.includes(ref)
          ? 'LIVE (confirmed)'
          : 'unconfirmed',
      ledgerStatus: credits.length
        ? reversals.length
          ? 'REVERSED'
          : 'SUCCESS'
        : 'not in ledger',
      reversed: reversals.length > 0,
      reversalLedgerId: reversals[0]?.id ?? '',
      reversedAt: iso(reversals[0]?.createdAt),
      fundingEvent: event
        ? `${event.status}/${event.source}/${event.environment}`
        : migrated
          ? 'none'
          : 'table not created yet',
      reconcileSkips,
    });
  }
  console.log('\n=== 1. All VTUGate funding credits in this database ===');
  const imported = await prisma.$queryRawUnsafe<any[]>(
    `SELECT l."vtugateEventRef" AS "ref", l."walletId", u."email", w."externalRef",
            l."amount", l."note", l."createdAt"
       FROM "WalletLedger" l
       LEFT JOIN "Wallet" w ON w."id" = l."walletId"
       LEFT JOIN "User" u ON u."id" = l."userId"
      WHERE l."type" = 'CREDIT_FUND' AND l."vtugateEventRef" IS NOT NULL
      ORDER BY l."createdAt"`,
  );
  console.table(
    imported.map((r) => ({
      ref: `${String(r.ref).slice(0, 12)}…`,
      email: r.email,
      walletId: r.walletId,
      externalRef: r.externalRef,
      amount: money(r.amount),
      source:
        r.note === 'Reconciled from funding-history' ? 'sync job' : 'webhook',
      createdAt: r.createdAt,
      inAuditList: refs.includes(r.ref) ? 'yes' : 'no',
    })),
  );
  console.log(
    `${imported.length} VTUGate funding credits in total, ${imported.filter((r) => !refs.includes(r.ref)).length} not in the audit list.`,
  );

  console.log('\n=== 2-3. Audited references ===');
  for (const row of report) {
    console.log(`\n--- ${String(row.ref)}`);
    console.table(row);
  }

  console.log('\n=== 4-6. Wallets that received these credits ===');
  for (const id of walletIds) {
    const [w] = await prisma.$queryRawUnsafe<any[]>(
      `SELECT w."id", w."userId", u."email", w."externalRef", w."balance", w."createdAt"
         FROM "Wallet" w LEFT JOIN "User" u ON u."id" = w."userId" WHERE w."id" = $1`,
      id,
    );
    const ledger = await prisma.$queryRawUnsafe<any[]>(
      `SELECT "id", "type"::text AS "type", "amount", "vtugateEventRef", "createdAt"
         ${migrated ? ', "reversesLedgerId"' : ''}
         FROM "WalletLedger" WHERE "walletId" = $1 ORDER BY "createdAt"`,
      id,
    );
    const sum = (rows: any[]) =>
      money(rows.reduce((s, l) => s + money(l.amount), 0));
    const signed = money(
      ledger.reduce(
        (s, l) =>
          s + (String(l.type).startsWith('CREDIT') ? 1 : -1) * money(l.amount),
        0,
      ),
    );
    const reversedIds = new Set(
      ledger.map((l) => l.reversesLedgerId).filter(Boolean),
    );
    const fundCredits = ledger.filter((l) => l.type === 'CREDIT_FUND');
    // Only DEV credits that are not reversed yet count toward the correction.
    const devOpen = fundCredits.filter(
      (l) => devRefs.includes(l.vtugateEventRef) && !reversedIds.has(l.id),
    );
    const liveCredits = fundCredits.filter(
      (l) => !devRefs.includes(l.vtugateEventRef) && !reversedIds.has(l.id),
    );
    const devTotal = sum(devOpen);
    const balance = money(w?.balance);
    const after = money(balance - devTotal);
    const purchases = sum(ledger.filter((l) => l.type === 'DEBIT_PURCHASE'));
    const refunds = sum(ledger.filter((l) => l.type === 'CREDIT_REFUND'));
    const lastDev = devOpen.length
      ? Math.max(...devOpen.map((l) => new Date(l.createdAt).getTime()))
      : 0;
    console.table({
      walletId: w?.id,
      email: w?.email,
      externalRef: w?.externalRef,
      walletCreatedAt: iso(w?.createdAt),
      currentBalance: balance,
      ledgerBalance: signed,
      balanceMatchesLedger: balance === signed,
      devCreditsToReverse: devOpen.length,
      devCreditsTotal: devTotal,
      expectedBalanceAfter: after,
      legitimateFundingCredits: sum(liveCredits),
      purchasesTotal: purchases,
      refundsTotal: refunds,
      netSpent: money(purchases - refunds),
      purchasesAfterFirstDevCredit: ledger.filter(
        (l) =>
          l.type === 'DEBIT_PURCHASE' &&
          devOpen.length &&
          new Date(l.createdAt).getTime() >=
            Math.min(...devOpen.map((d) => new Date(d.createdAt).getTime())),
      ).length,
      lastDevCreditAt: lastDev ? iso(lastDev) : '',
    });
    if (!devOpen.length) {
      console.log(
        'No unreversed DEV credits in this wallet. Nothing to correct.',
      );
    } else if (after < 0) {
      console.log(
        `SPENT: reversing all DEV credits would leave ${after}. The customer spent ${money(-after)} of DEV money. Execute refuses this; it needs a separate decision.`,
      );
    } else {
      console.log(
        `NOT SPENT: the balance covers the DEV credits; reversal leaves ${after}, no negative balance.`,
      );
    }
  }
}

/**
 * Read-only health check across every wallet:
 * - wallets whose deposits are held for review (RECOVERED) and why,
 * - wallets whose balance does not match their ledger,
 * - credits dated before their wallet existed (possible foreign imports),
 * - deposits currently held (QUARANTINED).
 */
async function health() {
  requireProduction();
  const history = await vtugateHistory().catch((e) => {
    console.warn(`VTUGate history unavailable: ${e.message}`);
    return new Map<string, Record<string, unknown>>();
  });

  const wallets = await prisma.$queryRawUnsafe<any[]>(
    `SELECT w."id", w."userId", u."email", w."externalRef", w."externalRefOrigin"::text AS "origin",
            w."balance", w."createdAt",
            COALESCE(SUM(CASE WHEN l."type"::text LIKE 'CREDIT%' THEN l."amount" ELSE -l."amount" END), 0) AS "ledger",
            COUNT(l."id") FILTER (WHERE l."type"::text = 'CREDIT_FUND')::int AS "fundingCredits"
       FROM "Wallet" w
       LEFT JOIN "User" u ON u."id" = w."userId"
       LEFT JOIN "WalletLedger" l ON l."walletId" = w."id"
      GROUP BY w."id", u."email"
      ORDER BY w."createdAt"`,
  );

  const recovered = wallets.filter((w) => w.origin === 'RECOVERED');
  console.log(
    `\n=== Wallets whose deposits are held for review (RECOVERED): ${recovered.length} of ${wallets.length} ===`,
  );
  console.table(
    recovered.length
      ? recovered.map((w) => ({
          walletId: w.id,
          email: w.email,
          externalRef: w.externalRef,
          refIsUserId: w.externalRef === w.userId,
          createdAt: iso(w.createdAt),
          balance: money(w.balance),
          fundingCredits: w.fundingCredits,
        }))
      : [{ result: 'none: every wallet credits automatically' }],
  );

  const mismatched = wallets.filter(
    (w) => money(w.balance) !== money(w.ledger),
  );
  console.log(
    `\n=== Balance does not match wallet history: ${mismatched.length} ===`,
  );
  console.table(
    mismatched.length
      ? mismatched.map((w) => ({
          walletId: w.id,
          email: w.email,
          balance: money(w.balance),
          ledger: money(w.ledger),
          difference: money(money(w.balance) - money(w.ledger)),
        }))
      : [{ result: 'none' }],
  );

  const credits = await prisma.$queryRawUnsafe<any[]>(
    `SELECT l."id", l."vtugateEventRef" AS "ref", l."amount", l."createdAt", w."id" AS "walletId",
            u."email", w."createdAt" AS "walletCreatedAt",
            EXISTS (SELECT 1 FROM "WalletLedger" r WHERE r."reversesLedgerId" = l."id") AS "reversed"
       FROM "WalletLedger" l
       JOIN "Wallet" w ON w."id" = l."walletId"
       LEFT JOIN "User" u ON u."id" = l."userId"
      WHERE l."type"::text = 'CREDIT_FUND' AND l."vtugateEventRef" IS NOT NULL`,
  );
  const suspicious = credits.filter((c) => {
    const v = history.get(c.ref);
    return (
      !c.reversed &&
      v?.date &&
      new Date(`${String(v.date as string).replace(' ', 'T')}Z`).getTime() <
        new Date(c.walletCreatedAt).getTime() - 60_000
    );
  });
  console.log(
    `\n=== Unreversed credits paid before their wallet existed: ${suspicious.length} ===`,
  );
  console.table(
    suspicious.length
      ? suspicious.map((c) => ({
          ref: c.ref,
          email: c.email,
          walletId: c.walletId,
          amount: money(c.amount),
          vtugateDate: history.get(c.ref)?.date,
          walletCreatedAt: iso(c.walletCreatedAt),
        }))
      : [
          {
            result: history.size
              ? 'none'
              : 'not checked (VTUGate history unavailable)',
          },
        ],
  );

  const held = await prisma.$queryRawUnsafe<any[]>(
    `SELECT f."id", f."providerRef", f."amount", f."reason", f."createdAt", u."email"
       FROM "FundingEvent" f LEFT JOIN "User" u ON u."id" = f."userId"
      WHERE f."status"::text = 'QUARANTINED' ORDER BY f."createdAt"`,
  );
  console.log(`\n=== Deposits currently held: ${held.length} ===`);
  console.table(
    held.length
      ? held.map((h) => ({
          eventId: h.id,
          ref: h.providerRef,
          email: h.email,
          amount: money(h.amount),
          reason: String(h.reason ?? '').split(':')[0],
          heldSince: iso(h.createdAt),
        }))
      : [{ result: 'none' }],
  );
}

/**
 * Write-mode check: PAYMENT_ENVIRONMENT=production AND the DATABASE_URL host
 * equals the separately configured LIVE hostname. Fails closed.
 */
function requireLiveDatabase() {
  const host = assertLiveDatabase({
    paymentEnvironment: process.env.PAYMENT_ENVIRONMENT,
    databaseUrl: process.env.DATABASE_URL,
    expectedHostFlag: arg('live-db-host'),
    expectedHostEnv: process.env.LIVE_DATABASE_HOST,
  });
  console.log(`LIVE database host verified: ${host}`);
}

async function execute() {
  requireLiveDatabase();
  const walletId = arg('wallet-id');
  const refs = (arg('refs') || '')
    .split(',')
    .map((r) => r.trim())
    .filter(Boolean);
  const before = Number(arg('expect-before'));
  const after = Number(arg('expect-after'));
  const approvedBy = arg('approved-by');
  const reason =
    arg('reason') || 'Deposit was made in the DEV environment, not LIVE';
  if (
    !walletId ||
    !refs.length ||
    !Number.isFinite(before) ||
    !Number.isFinite(after) ||
    !approvedBy
  ) {
    throw new Error(
      'execute needs --wallet-id --refs --expect-before --expect-after --approved-by',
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
            environment: PaymentEnvironment.PRODUCTION,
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
  console.log(`Done. Wallet ${walletId} balance is now ${money(after)}.`);
}

const mode = process.argv[2];
(mode === 'execute'
  ? execute()
  : mode === 'refs'
    ? auditRefs()
    : mode === 'health'
      ? health()
      : audit()
)
  .catch((err) => {
    if (err instanceof FundingReversalError) {
      console.error(`${err.code}: ${err.message}`);
    } else {
      console.error(err instanceof Error ? err.message : err);
    }
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
