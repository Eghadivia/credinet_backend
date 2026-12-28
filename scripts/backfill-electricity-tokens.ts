/**
 * Backfill prepaid electricity tokens for past purchases.
 *
 * Finds successful ELECTRICITY transactions with no stored token, asks
 * VTUGate's transactionstatus endpoint for each one, and saves the token
 * (plus units / customer details when those are missing).
 *
 * Dry run by default (reads VTUGate, writes nothing):
 *   npx ts-node -r tsconfig-paths/register --transpile-only scripts/backfill-electricity-tokens.ts
 *
 * Apply the writes:
 *   APPLY=1 npx ts-node -r tsconfig-paths/register --transpile-only scripts/backfill-electricity-tokens.ts
 *
 * Optional env:
 *   REFERENCE=tx_123   only this transaction
 *   SINCE=2026-11-01   only purchases created on/after this date
 *   LIMIT=200          max rows to process (default 200)
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { VtuGateProvider } from '../src/integrations/vtugate.provider';
import {
  classifyVtuGateOutcome,
  extractElectricitySettlement,
} from '../src/integrations/vtugate-response.util';

const prisma = new PrismaClient();
const APPLY = process.env.APPLY === '1';
const REFERENCE = process.env.REFERENCE?.trim() || null;
const SINCE = process.env.SINCE ? new Date(process.env.SINCE) : null;
const LIMIT = Number(process.env.LIMIT) > 0 ? Number(process.env.LIMIT) : 200;

/** Legacy rows stored the token inside `units` as "TOKEN 1234...". */
function hasLegacyToken(units: string | null) {
  if (!units) return false;
  const t = units.trim();
  return /^TOKEN\b/i.test(t) || t.replace(/\D/g, '').length >= 16;
}

async function lookup(provider: VtuGateProvider, ids: string[]) {
  for (const id of ids) {
    const raw = await provider.queryPurchaseStatus(id);
    if (raw && classifyVtuGateOutcome(raw) === 'success') {
      return { id, raw };
    }
  }
  return null;
}

async function main() {
  if (SINCE && Number.isNaN(SINCE.getTime())) {
    throw new Error(`Invalid SINCE date: ${process.env.SINCE}`);
  }
  const provider = new VtuGateProvider(new ConfigService());

  const rows = await prisma.transaction.findMany({
    where: {
      type: 'ELECTRICITY',
      status: 'SUCCESS',
      OR: [{ token: null }, { token: '' }],
      ...(REFERENCE ? { reference: REFERENCE } : {}),
      ...(SINCE ? { createdAt: { gte: SINCE } } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: LIMIT,
  });

  console.log(APPLY ? 'APPLYING token backfill' : 'DRY RUN — no writes', {
    candidates: rows.length,
  });

  const summary = { found: 0, saved: 0, noToken: 0, notFound: 0, skipped: 0 };

  for (const tx of rows) {
    if (
      String(tx.paymentUsedFor ?? '').toLowerCase() === 'debt' ||
      /^DEBT\|/i.test(tx.units ?? '') ||
      hasLegacyToken(tx.units)
    ) {
      summary.skipped++;
      continue;
    }

    // VTUGate transaction id is the reliable key; our reference is the fallback.
    const ids = [tx.providerTransactionId, tx.reference].filter(
      (v): v is string => Boolean(v && v.trim()),
    );
    const hit = await lookup(provider, ids);
    if (!hit) {
      summary.notFound++;
      console.log('  not found / not success', tx.reference, ids);
      continue;
    }

    const s = extractElectricitySettlement(hit.raw, Number(tx.amount));
    if (s.isDebtPayment || !s.token) {
      summary.noToken++;
      console.log('  no token in VTUGate response', tx.reference);
      continue;
    }

    summary.found++;
    console.log('  token', tx.reference, `${s.token.slice(0, 6)}…`, {
      via: hit.id,
    });
    if (!APPLY) continue;

    const data: Record<string, unknown> = { token: s.token };
    if (!tx.units && s.units) data.units = s.units;
    if (!tx.meterCustomerName && s.customerName) {
      data.meterCustomerName = s.customerName;
    }
    if (!tx.serviceAddress && s.customerAddress) {
      data.serviceAddress = s.customerAddress;
    }
    await prisma.transaction.update({ where: { id: tx.id }, data });
    summary.saved++;
  }

  console.log('Done', summary);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
