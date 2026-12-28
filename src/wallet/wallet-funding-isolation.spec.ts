/* eslint-disable @typescript-eslint/require-await */
/* eslint-disable @typescript-eslint/only-throw-error */
/**
 * Wallet funding: environment isolation, ownership, idempotency, reversal.
 *
 * Each "server" (DEV / LIVE) gets its own in-memory database and its own
 * WalletService. VTUGate merchants are faked: a merchant owns customers
 * (one per BVN, like VTUGate), virtual accounts, and funding history.
 */
import * as crypto from 'crypto';
import {
  FundingEventStatus,
  FundingRefOrigin,
  WalletLedgerType,
} from '@prisma/client';
import { WalletService } from './wallet.service';
import { FundingEnvironmentService } from './funding/funding-environment.service';
import {
  evaluateFundingEnvironment,
  readFundingConfig,
} from './funding/funding-environment';
import { redactPayload } from './funding/funding-redact';
import { VtuGateVirtualAccountChannel } from './funding/vtugate-virtual-account.channel';

const LIVE_MERCHANT = 'oscar.eghadivia@credinet.net';
const DEV_MERCHANT = 'dev-merchant@credinet.test';
const BVN = '22222220482';
const EMAIL = 'waduvechi@gmail.com';

// ---------------------------------------------------------------- fake DB

type Row = Record<string, any>;

function matchValue(actual: unknown, cond: unknown): boolean {
  if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
    const c = cond as Record<string, unknown>;
    if ('in' in c) return (c.in as unknown[]).includes(actual);
    if ('not' in c) {
      return c.not === null ? actual != null : !matchValue(actual, c.not);
    }
    if ('contains' in c) return String(actual ?? '').includes(String(c.contains));
    if ('gte' in c) return Number(actual) >= Number(c.gte);
    if ('is' in c) return true;
  }
  return actual === cond;
}

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'NOT') {
      return (cond as Row[]).every((w) => !matches(row, w));
    }
    if (key === 'provider_providerRef') {
      return (
        row.provider === (cond as Row).provider &&
        row.providerRef === (cond as Row).providerRef
      );
    }
    return matchValue(row[key], cond);
  });
}

function p2002(): never {
  throw { code: 'P2002' };
}

let seq = 0;
function stamp() {
  seq += 1;
  return new Date(Date.now() + seq);
}

function createFakeDb() {
  const t: Record<string, Row[]> = {
    user: [],
    wallet: [],
    walletLedger: [],
    fundingEvent: [],
    vtugateCustomerMap: [],
    transaction: [],
  };
  const unique: Record<string, string[][]> = {
    wallet: [['userId'], ['externalRef']],
    walletLedger: [['vtugateEventRef'], ['reversesLedgerId']],
    fundingEvent: [['provider', 'providerRef'], ['ledgerId'], ['reversalLedgerId']],
    vtugateCustomerMap: [['bvnHash']],
  };
  const defaults: Record<string, () => Row> = {
    wallet: () => ({
      balance: 0,
      kycComplete: false,
      accounts: [],
      externalRefOrigin: FundingRefOrigin.ISSUED,
      externalRefLinkedAt: new Date(),
    }),
    walletLedger: () => ({
      vtugateEventRef: null,
      reversesLedgerId: null,
      transactionId: null,
      note: null,
    }),
    fundingEvent: () => ({ ledgerId: null, reversalLedgerId: null }),
  };

  function checkUnique(name: string, row: Row, selfId?: string) {
    for (const keys of unique[name] ?? []) {
      if (keys.some((k) => row[k] == null)) continue;
      const clash = t[name].some(
        (r) => r.id !== selfId && keys.every((k) => r[k] === row[k]),
      );
      if (clash) p2002();
    }
  }

  function applyData(row: Row, data: Row) {
    for (const [k, v] of Object.entries(data)) {
      if (v && typeof v === 'object' && 'increment' in v) {
        row[k] = Math.round((Number(row[k]) + Number(v.increment)) * 100) / 100;
      } else if (v && typeof v === 'object' && 'decrement' in v) {
        row[k] = Math.round((Number(row[k]) - Number(v.decrement)) * 100) / 100;
      } else if (v !== undefined) {
        row[k] = v;
      }
    }
  }

  function withInclude(name: string, row: Row | null, args: Row) {
    if (!row) return null;
    const copy = { ...row };
    if (name === 'wallet' && args.include?.user) {
      const user = t.user.find((u) => u.id === row.userId);
      copy.user = user ? { bvn: user.bvn, middleName: user.middleName } : null;
    }
    if (name === 'user' && args.select?.wallet) {
      copy.wallet = t.wallet.find((w) => w.userId === row.id) ?? null;
    }
    return copy;
  }

  function model(name: string) {
    return {
      findUnique: async (args: Row) =>
        withInclude(name, t[name].find((r) => matches(r, args.where)) ?? null, args),
      findFirst: async (args: Row) => {
        if (name === 'user') return null;
        return withInclude(name, t[name].find((r) => matches(r, args.where)) ?? null, args);
      },
      findMany: async (args: Row = {}) => {
        let rows = t[name].filter((r) => matches(r, args.where));
        if (args.orderBy?.createdAt) {
          const dir = args.orderBy.createdAt === 'desc' ? -1 : 1;
          rows = [...rows].sort(
            (a, b) => dir * (a.createdAt.getTime() - b.createdAt.getTime()),
          );
        }
        if (args.skip) rows = rows.slice(args.skip);
        if (args.take) rows = rows.slice(0, args.take);
        return rows.map((r) => ({ ...r }));
      },
      count: async (args: Row = {}) =>
        t[name].filter((r) => matches(r, args.where)).length,
      create: async (args: Row) => {
        const row: Row = {
          id: crypto.randomUUID(),
          ...(defaults[name]?.() ?? {}),
          createdAt: stamp(),
          updatedAt: new Date(),
        };
        applyData(row, args.data);
        checkUnique(name, row);
        t[name].push(row);
        return withInclude(name, row, args);
      },
      createMany: async (args: Row) => {
        let count = 0;
        for (const data of args.data as Row[]) {
          try {
            await model(name).create({ data });
            count += 1;
          } catch (e) {
            if (!args.skipDuplicates) throw e;
          }
        }
        return { count };
      },
      update: async (args: Row) => {
        const row = t[name].find((r) => matches(r, args.where));
        if (!row) throw new Error(`${name} not found`);
        const next = { ...row };
        applyData(next, args.data);
        checkUnique(name, next, row.id);
        Object.assign(row, next, { updatedAt: new Date() });
        return withInclude(name, row, args);
      },
      updateMany: async (args: Row) => {
        const rows = t[name].filter((r) => matches(r, args.where));
        rows.forEach((r) => applyData(r, args.data));
        return { count: rows.length };
      },
      upsert: async (args: Row) => {
        const row = t[name].find((r) => matches(r, args.where));
        if (row) return model(name).update({ ...args, data: args.update });
        return model(name).create({ ...args, data: args.create });
      },
      deleteMany: async (args: Row) => {
        const before = t[name].length;
        t[name] = t[name].filter((r) => !matches(r, args.where));
        return { count: before - t[name].length };
      },
    };
  }

  let lock: Promise<void> = Promise.resolve();
  const prisma: Row = {
    user: model('user'),
    wallet: model('wallet'),
    walletLedger: model('walletLedger'),
    fundingEvent: model('fundingEvent'),
    vtugateCustomerMap: model('vtugateCustomerMap'),
    transaction: model('transaction'),
    // Callback transactions run one at a time and roll back on error.
    $transaction: async (arg: unknown) => {
      if (Array.isArray(arg)) return Promise.all(arg);
      const previous = lock;
      let release!: () => void;
      lock = new Promise<void>((r) => (release = r));
      await previous;
      const snapshot = structuredClone(t);
      try {
        return await (arg as (tx: unknown) => Promise<unknown>)(prisma);
      } catch (err) {
        for (const key of Object.keys(t)) t[key] = snapshot[key];
        throw err;
      } finally {
        release();
      }
    },
  };
  return { prisma, tables: t };
}

// ---------------------------------------------------------- fake VTUGate

type Funding = {
  external_ref: string;
  amount: string;
  ref_no: string;
  date: string;
  status: string;
};

function vtuDate(d: Date) {
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

function createMerchant(email: string) {
  const customers: Array<{
    external_ref: string;
    bvn: string;
    created_at: string;
    accounts: Row[];
  }> = [];
  const fundings: Funding[] = [];
  let acct = 6639608960 + Math.floor(Math.random() * 1000) * 10;

  const channel = {
    name: `fake-${email}`,
    async merchantIdentity() {
      return { status: true, data: { email, business_name: 'Credinet Limited' } };
    },
    async issueAccounts(input: { externalRef: string; bvn: string }) {
      if (customers.some((c) => c.bvn === input.bvn)) {
        const raw = {
          status: false,
          message: "Identity details already match an existing customer; we won't issue a second",
        };
        return { accounts: [], raw };
      }
      acct += 1;
      const accounts = [
        {
          provider: 'paymentpoint',
          bankName: 'PalmPay',
          acctNum: String(acct),
          acctName: 'FaazTechSolutions(Paymentpoint)',
          status: 'approved',
        },
      ];
      customers.push({
        external_ref: input.externalRef,
        bvn: input.bvn,
        created_at: vtuDate(new Date()),
        accounts,
      });
      return { accounts, raw: { status: true, data: { accounts } } };
    },
    async listCustomers() {
      return {
        status: true,
        data: customers.map((c) => ({
          external_ref: c.external_ref,
          created_at: c.created_at,
          accounts: c.accounts.map((a) => ({
            provider: a.provider,
            bank_name: a.bankName,
            acct_num: a.acctNum,
            acct_name: a.acctName,
            status: a.status,
          })),
        })),
      };
    },
    parseListedAccounts: undefined,
    async fundingHistory() {
      return { status: true, data: [...fundings].reverse() };
    },
    async registerWebhook() {
      return { status: true };
    },
  };

  /** Transfer `gross` naira; PaymentPoint keeps 0.55%. */
  function deposit(externalRef: string, gross: number, at = new Date()) {
    const net = Math.round(gross * (1 - 0.0055) * 100) / 100;
    const row: Funding = {
      external_ref: externalRef,
      amount: net.toFixed(2),
      ref_no: `pp_${crypto.randomBytes(20).toString('hex')}`,
      date: vtuDate(at),
      status: 'success',
    };
    fundings.push(row);
    return {
      row,
      webhook: {
        event: 'customer.wallet.funded',
        data: {
          external_ref: row.external_ref,
          amount: net,
          ref_no: row.ref_no,
          date: row.date,
        },
      },
    };
  }

  function seedCustomer(externalRef: string, bvn: string, createdAt: Date) {
    acct += 1;
    const accounts = [
      {
        provider: 'paymentpoint',
        bankName: 'PalmPay',
        acctNum: String(acct),
        acctName: 'FaazTechSolutions-man(Paymentpoint)',
        status: 'approved',
      },
    ];
    customers.push({
      external_ref: externalRef,
      bvn,
      created_at: vtuDate(createdAt),
      accounts,
    });
    return accounts;
  }

  return { email, channel, customers, fundings, deposit, seedCustomer };
}

type Merchant = ReturnType<typeof createMerchant>;

// ----------------------------------------------------------- servers

function createServer(
  environment: 'development' | 'production' | '',
  merchant: Merchant,
  extra: Record<string, string> = {},
) {
  const values: Record<string, string> = {
    PAYMENT_ENVIRONMENT: environment,
    VTUGATE_PRODUCTION_MERCHANT_EMAIL: LIVE_MERCHANT,
    VTUGATE_API_KEY: `key-${merchant.email}`,
    WALLET_FUNDING_RECONCILE_ENABLED: 'true',
    ...extra,
  };
  const config = { get: (k: string) => values[k] };
  const db = createFakeDb();
  const fundingEnv = new FundingEnvironmentService(
    config as never,
    merchant.channel as never,
  );
  const service = new WalletService(
    db.prisma as never,
    merchant.channel as never,
    config as never,
    fundingEnv,
  );

  async function registerUser(id = crypto.randomUUID()) {
    db.tables.user.push({
      id,
      email: EMAIL,
      firstName: 'oscar',
      lastName: 'eghadivia',
      middleName: null,
      phone: '08012345678',
      bvn: null,
      createdAt: new Date(),
    });
    return id;
  }

  const wallet = (userId: string) =>
    db.tables.wallet.find((w) => w.userId === userId);
  const balance = (userId: string) => Number(wallet(userId)?.balance ?? 0);
  const ledger = (userId: string) =>
    db.tables.walletLedger.filter((l) => l.userId === userId);

  return { service, db, registerUser, wallet, balance, ledger, merchant };
}

async function onboard(server: ReturnType<typeof createServer>) {
  const userId = await server.registerUser();
  await server.service.completeKyc(userId, { bvn: BVN });
  const w = server.wallet(userId)!;
  return { userId, externalRef: w.externalRef as string, accounts: w.accounts };
}

// =================================================================== tests

describe('Funding environment check', () => {
  const cfg = (env: string) =>
    readFundingConfig({
      get: (k: string) =>
        (({
          PAYMENT_ENVIRONMENT: env,
          VTUGATE_PRODUCTION_MERCHANT_EMAIL: LIVE_MERCHANT,
          VTUGATE_API_KEY: 'k',
        }) as Record<string, string>)[k],
    });

  it('disables DEV funding when DEV uses the production merchant key', () => {
    const s = evaluateFundingEnvironment(cfg('development'), {
      email: LIVE_MERCHANT,
      businessName: 'x',
    });
    expect(s.enabled).toBe(false);
    expect(s.reconcileEnabled).toBe(false);
    expect(s.problems.join()).toMatch(/PRODUCTION VTUGate merchant/);
  });

  it('disables LIVE funding when LIVE uses a non-production merchant key', () => {
    const s = evaluateFundingEnvironment(cfg('production'), {
      email: DEV_MERCHANT,
      businessName: 'x',
    });
    expect(s.enabled).toBe(false);
  });

  it('requires PAYMENT_ENVIRONMENT explicitly (NODE_ENV is not used)', () => {
    const s = evaluateFundingEnvironment(cfg(''), {
      email: LIVE_MERCHANT,
      businessName: 'x',
    });
    expect(s.enabled).toBe(false);
  });

  it('never logs the API key, only a fingerprint', () => {
    const s = evaluateFundingEnvironment(cfg('production'), {
      email: LIVE_MERCHANT,
      businessName: 'x',
    });
    expect(s.keyFingerprint).toMatch(/^[0-9a-f]{12}$/);
    expect(JSON.stringify(s)).not.toContain('"k"');
  });
});

describe('Webhook signature', () => {
  const channel = new VtuGateVirtualAccountChannel(
    {} as never,
    { get: () => 'secret-key' } as never,
  );
  const body = '{"event":"customer.wallet.funded"}';
  const good = crypto.createHmac('sha256', 'secret-key').update(body).digest('hex');

  it('accepts a valid HMAC and rejects tampered or malformed ones', () => {
    expect(channel.verifyIncomingSignature(body, good)).toBe(true);
    expect(channel.verifyIncomingSignature(body, `sha256=${good}`)).toBe(true);
    expect(channel.verifyIncomingSignature(`${body} `, good)).toBe(false);
    expect(channel.verifyIncomingSignature(body, 'abc')).toBe(false);
    expect(channel.verifyIncomingSignature(body, undefined)).toBe(false);
  });
});

describe('Payload redaction', () => {
  it('masks personal data and keeps references', () => {
    const out = redactPayload({
      data: { bvn: '22222220482', phone: '08012345678', ref_no: 'pp_1', amount: 10 },
    }) as Row;
    expect(out.data.bvn).toBe('***82');
    expect(out.data.phone).toBe('***78');
    expect(out.data.ref_no).toBe('pp_1');
    expect(out.data.amount).toBe(10);
  });
});

describe('DEV and LIVE isolation with separate VTUGate merchants', () => {
  let liveMerchant: Merchant;
  let devMerchant: Merchant;
  let live: ReturnType<typeof createServer>;
  let dev: ReturnType<typeof createServer>;

  beforeEach(() => {
    liveMerchant = createMerchant(LIVE_MERCHANT);
    devMerchant = createMerchant(DEV_MERCHANT);
    live = createServer('production', liveMerchant);
    dev = createServer('development', devMerchant);
  });

  it('Test 1: a DEV deposit credits DEV only', async () => {
    const d = await onboard(dev);
    const l = await onboard(live);
    const { webhook } = devMerchant.deposit(d.externalRef, 2000);

    await dev.service.handleIncomingWebhook(webhook);
    await dev.service.reconcileFundingHistory();
    await live.service.reconcileFundingHistory();

    expect(dev.balance(d.userId)).toBe(1989);
    expect(dev.ledger(d.userId)).toHaveLength(1);
    expect(live.balance(l.userId)).toBe(0);
    expect(live.ledger(l.userId)).toHaveLength(0);
    expect(live.db.tables.fundingEvent).toHaveLength(0);
  });

  it('Test 2: a LIVE deposit credits LIVE only', async () => {
    const d = await onboard(dev);
    const l = await onboard(live);
    const { webhook } = liveMerchant.deposit(l.externalRef, 2000);

    await live.service.handleIncomingWebhook(webhook);
    await live.service.reconcileFundingHistory();
    await dev.service.reconcileFundingHistory();

    expect(live.balance(l.userId)).toBe(1989);
    expect(live.ledger(l.userId)).toHaveLength(1);
    expect(dev.balance(d.userId)).toBe(0);
    expect(dev.ledger(d.userId)).toHaveLength(0);
  });

  it('Test 3: same email and BVN in both environments never cross', async () => {
    const d = await onboard(dev);
    const l = await onboard(live);
    expect(d.externalRef.startsWith('dev_')).toBe(true);
    expect(l.externalRef.startsWith('live_')).toBe(true);
    expect((d.accounts as Row[])[0].acctNum).not.toBe(
      (l.accounts as Row[])[0].acctNum,
    );

    const devDep = devMerchant.deposit(d.externalRef, 2000);
    const liveDep = liveMerchant.deposit(l.externalRef, 3000);
    await dev.service.handleIncomingWebhook(devDep.webhook);
    await live.service.handleIncomingWebhook(liveDep.webhook);

    // A webhook delivered to the wrong server is never credited there.
    const crossToLive = await live.service.handleIncomingWebhook(devDep.webhook);
    const crossToDev = await dev.service.handleIncomingWebhook(liveDep.webhook);
    expect(crossToLive.status).toBe(FundingEventStatus.FOREIGN);
    expect(crossToDev.status).toBe(FundingEventStatus.FOREIGN);

    await dev.service.reconcileFundingHistory();
    await live.service.reconcileFundingHistory();

    expect(dev.balance(d.userId)).toBe(1989);
    expect(live.balance(l.userId)).toBe(2983.5);
    expect(dev.ledger(d.userId).map((r) => r.vtugateEventRef)).toEqual([
      devDep.row.ref_no,
    ]);
    expect(live.ledger(l.userId).map((r) => r.vtugateEventRef)).toEqual([
      liveDep.row.ref_no,
    ]);
  });
});

describe('Shared VTUGate merchant (the current setup)', () => {
  it('DEV refuses to issue accounts, credit, or reconcile with the production merchant', async () => {
    const shared = createMerchant(LIVE_MERCHANT);
    const dev = createServer('development', shared);
    const userId = await dev.registerUser();

    await expect(dev.service.completeKyc(userId, { bvn: BVN })).rejects.toThrow(
      /not available/,
    );
    const rec = await dev.service.reconcileFundingHistory();
    expect(rec.skipped).toBe(true);
    const hook = await dev.service.applyFundingEvent({
      externalRef: 'live_x',
      amount: 100,
      eventRef: 'pp_x',
    });
    expect(hook.credited).toBe(false);
    expect(dev.db.tables.fundingEvent).toHaveLength(0);
    expect(shared.customers).toHaveLength(0);
  });

  it('Test 6: historical DEV deposits are not imported by LIVE reconciliation', async () => {
    const shared = createMerchant(LIVE_MERCHANT);
    const legacyRef = 'cfd3abdf-f6e0-4f10-bc3b-8078c5f81a25';
    const accounts = shared.seedCustomer(legacyRef, BVN, new Date('2026-09-28T13:06:22Z'));
    // The five deposits made while testing on DEV.
    shared.deposit(legacyRef, 5000, new Date('2026-10-06T05:39:09Z'));
    shared.deposit(legacyRef, 5000, new Date('2026-10-12T04:13:50Z'));
    shared.deposit(legacyRef, 2000, new Date('2026-10-23T03:35:03Z'));
    shared.deposit(legacyRef, 3000, new Date('2026-10-29T01:07:13Z'));
    shared.deposit(legacyRef, 2000, new Date('2026-11-03T01:53:14Z'));

    const live = createServer('production', shared);
    // Path A: VTUGate refuses a second customer for the BVN and LIVE has no
    // record of it, so LIVE must not grab the existing customer.
    const userA = await live.registerUser();
    await expect(live.service.completeKyc(userA, { bvn: BVN })).rejects.toThrow(
      /contact support/,
    );

    // Path B: LIVE's own BVN map points at the legacy customer (how the
    // incident wallet was linked). It links, but nothing is auto-credited.
    live.db.tables.vtugateCustomerMap.push({
      bvnHash: crypto.createHash('sha256').update(BVN).digest('hex'),
      externalRef: legacyRef,
      accounts,
      updatedAt: new Date(),
    });
    const userB = await live.registerUser();
    await live.service.completeKyc(userB, { bvn: BVN });
    expect(live.wallet(userB)!.externalRefOrigin).toBe(FundingRefOrigin.RECOVERED);

    const summary = await live.service.reconcileFundingHistory();
    expect(summary.credited).toBe(0);
    expect(summary.quarantined).toBe(5);
    expect(live.balance(userB)).toBe(0);
    expect(live.ledger(userB)).toHaveLength(0);
    expect(
      live.db.tables.fundingEvent.every(
        (e) => e.status === FundingEventStatus.QUARANTINED,
      ),
    ).toBe(true);
  });
});

describe('Idempotency', () => {
  let merchant: Merchant;
  let live: ReturnType<typeof createServer>;
  beforeEach(() => {
    merchant = createMerchant(LIVE_MERCHANT);
    live = createServer('production', merchant);
  });

  it('Test 4: the same webhook delivered twice (and concurrently) credits once', async () => {
    const l = await onboard(live);
    const { webhook } = merchant.deposit(l.externalRef, 2000);

    const results = await Promise.all([
      live.service.handleIncomingWebhook(webhook),
      live.service.handleIncomingWebhook(webhook),
    ]);
    await live.service.handleIncomingWebhook(webhook);

    expect(results.map((r) => r.status)).toContain(FundingEventStatus.CREDITED);
    expect(live.balance(l.userId)).toBe(1989);
    expect(live.ledger(l.userId)).toHaveLength(1);
    expect(live.db.tables.fundingEvent).toHaveLength(1);
  });

  it('Test 5: reconciliation re-runs (after a webhook) never add credit', async () => {
    const l = await onboard(live);
    const a = merchant.deposit(l.externalRef, 2000);
    merchant.deposit(l.externalRef, 5000);
    await live.service.handleIncomingWebhook(a.webhook);

    const first = await live.service.reconcileFundingHistory();
    const second = await live.service.reconcileFundingHistory();
    const third = await live.service.reconcileFundingHistory();

    expect(first.credited).toBe(1);
    expect(second.credited).toBe(0);
    expect(third.duplicate).toBe(2);
    expect(live.balance(l.userId)).toBe(1989 + 4972.5);
    expect(live.ledger(l.userId)).toHaveLength(2);
  });

  it('rolls back the funding event if the ledger write fails', async () => {
    const l = await onboard(live);
    const { webhook } = merchant.deposit(l.externalRef, 2000);
    const original = live.db.prisma.walletLedger.create;
    live.db.prisma.walletLedger.create = async () => {
      throw new Error('ledger unavailable');
    };
    await expect(live.service.handleIncomingWebhook(webhook)).rejects.toThrow(
      'ledger unavailable',
    );
    live.db.prisma.walletLedger.create = original;

    expect(live.balance(l.userId)).toBe(0);
    expect(live.db.tables.fundingEvent).toHaveLength(0);
    // The provider retry then succeeds exactly once.
    await live.service.handleIncomingWebhook(webhook);
    expect(live.balance(l.userId)).toBe(1989);
  });
});

describe('Ownership', () => {
  it('Test 7: events without provable ownership are quarantined, then released once by an admin', async () => {
    const merchant = createMerchant(LIVE_MERCHANT);
    const live = createServer('production', merchant);
    const l = await onboard(live);

    const unknown = await live.service.applyFundingEvent({
      externalRef: 'some-other-customer',
      amount: 500,
      eventRef: 'pp_unknown',
    });
    expect(unknown.status).toBe(FundingEventStatus.QUARANTINED);

    // A wallet linked to a recovered legacy customer.
    const w = live.wallet(l.userId)!;
    w.externalRef = 'legacy-shared-customer';
    w.externalRefOrigin = FundingRefOrigin.RECOVERED;
    const ambiguous = await live.service.applyFundingEvent({
      externalRef: 'legacy-shared-customer',
      amount: 1989,
      eventRef: 'pp_ambiguous',
    });
    expect(ambiguous.status).toBe(FundingEventStatus.QUARANTINED);
    expect(ambiguous.reason).toMatch(/UNVERIFIED_CUSTOMER_OWNERSHIP/);

    // Receiving account that is not on the wallet.
    w.externalRef = l.externalRef;
    w.externalRefOrigin = FundingRefOrigin.ISSUED;
    const wrongAccount = await live.service.applyFundingEvent({
      externalRef: l.externalRef,
      amount: 100,
      eventRef: 'pp_wrong_acct',
      receivingAccount: '0000000000',
    });
    expect(wrongAccount.reason).toMatch(/ACCOUNT_MISMATCH/);
    expect(live.balance(l.userId)).toBe(0);

    const event = live.db.tables.fundingEvent.find(
      (e) => e.providerRef === 'pp_wrong_acct',
    )!;
    await live.service.releaseQuarantinedFunding(event.id, 'admin-1');
    await expect(
      live.service.releaseQuarantinedFunding(event.id, 'admin-1'),
    ).rejects.toThrow(/Only QUARANTINED/);
    expect(live.balance(l.userId)).toBe(100);
  });

  it('Test 8: deleting and re-registering with the same BVN does not re-credit old deposits', async () => {
    const merchant = createMerchant(LIVE_MERCHANT);
    const live = createServer('production', merchant);
    const first = await onboard(live);
    const old1 = merchant.deposit(first.externalRef, 5000);
    const old2 = merchant.deposit(first.externalRef, 2000);
    await live.service.handleIncomingWebhook(old1.webhook);
    await live.service.handleIncomingWebhook(old2.webhook);
    expect(live.balance(first.userId)).toBe(6961.5);

    const user = live.db.tables.user.find((u) => u.id === first.userId)!;
    user.bvn = BVN;
    await live.service.archiveUserWallet(first.userId);
    live.db.tables.user = live.db.tables.user.filter((u) => u.id !== first.userId);

    const second = await onboard(live);
    // Same BVN -> same VTUGate customer and account numbers.
    expect(second.externalRef).toBe(first.externalRef);

    await live.service.reconcileFundingHistory();
    await live.service.handleIncomingWebhook(old1.webhook);
    expect(live.balance(second.userId)).toBe(0);
    expect(live.ledger(second.userId)).toHaveLength(0);

    const fresh = merchant.deposit(second.externalRef, 2000);
    await live.service.handleIncomingWebhook(fresh.webhook);
    expect(live.balance(second.userId)).toBe(1989);
  });
});

describe('Reversal and LIVE correction', () => {
  const refs = {
    genuine: 'pp_b42c47e1b5abe750a0396f82745555debdaa5375',
    dev1: 'pp_58d0edf59fe1997b176faa1cfaca73098a39d7f8',
    dev2: 'pp_ef09d004fc3a5762c8c8c0ce5eda7409e7940ddf',
    dev3: 'pp_754fff841ac516f52ea8a781ce7f3df22f4e8cc4',
    dev4: 'pp_f37fc2950feb551ad10c4f9dc59e457cb61d5249',
  };

  /** The affected LIVE wallet as shown in the screenshots. */
  function incidentWallet() {
    const live = createServer('production', createMerchant(LIVE_MERCHANT));
    const userId = 'live-user';
    const walletId = 'live-wallet';
    live.db.tables.wallet.push({
      id: walletId,
      userId,
      externalRef: 'cfd3abdf-f6e0-4f10-bc3b-8078c5f81a25',
      externalRefOrigin: FundingRefOrigin.RECOVERED,
      externalRefLinkedAt: new Date('2026-11-03T01:50:00Z'),
      balance: 16129.5,
      kycComplete: true,
      accounts: [],
      createdAt: new Date('2026-11-03T01:50:00Z'),
    });
    const credits: Array<[string, number]> = [
      [refs.dev4, 4972.5],
      [refs.dev3, 4972.5],
      [refs.dev2, 1989],
      [refs.dev1, 2983.5],
      [refs.genuine, 1989],
    ];
    let bal = 0;
    for (const [ref, amount] of credits) {
      bal += amount;
      live.db.tables.walletLedger.push({
        id: `ledger-${ref}`,
        walletId,
        userId,
        type: WalletLedgerType.CREDIT_FUND,
        amount,
        balanceAfter: bal,
        vtugateEventRef: ref,
        reversesLedgerId: null,
        transactionId: null,
        note: 'Reconciled from funding-history',
        createdAt: stamp(),
      });
    }
    for (const tx of ['tx_1793672698193', 'tx_1793672795194']) {
      bal -= 388.5;
      live.db.tables.walletLedger.push({
        id: `ledger-${tx}`,
        walletId,
        userId,
        type: WalletLedgerType.DEBIT_PURCHASE,
        amount: 388.5,
        balanceAfter: bal,
        vtugateEventRef: null,
        reversesLedgerId: null,
        transactionId: tx,
        note: `DATA ${tx}`,
        createdAt: stamp(),
      });
    }
    expect(Math.round(bal * 100) / 100).toBe(16129.5);
    return { live, userId, walletId };
  }

  it('Test 9: the same funding reference cannot be reversed twice', async () => {
    const { live, walletId } = incidentWallet();
    const input = {
      providerRef: refs.dev1,
      reason: 'Deposit was made in DEV',
      adminId: 'admin-1',
      expectedWalletId: walletId,
    };
    await live.service.reverseFunding(input);
    await expect(live.service.reverseFunding(input)).rejects.toThrow(
      /ALREADY_REVERSED/,
    );
    const both = await Promise.allSettled([
      live.service.reverseFunding({ ...input, providerRef: refs.dev2 }),
      live.service.reverseFunding({ ...input, providerRef: refs.dev2 }),
    ]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    await expect(
      live.service.reverseFunding({ ...input, expectedWalletId: 'other' }),
    ).rejects.toThrow(/ALREADY_REVERSED|WRONG_WALLET/);
  });

  it('Test 10: approved correction leaves ₦1,212.00 with full history visible', async () => {
    const { live, userId, walletId } = incidentWallet();
    for (const ref of [refs.dev1, refs.dev2, refs.dev3, refs.dev4]) {
      await live.service.reverseFunding({
        providerRef: ref,
        reason: 'Deposit was made in the DEV environment, not LIVE',
        adminId: 'admin-1',
        expectedWalletId: walletId,
      });
    }
    expect(live.balance(userId)).toBe(1212);

    const customer = await live.service.getLedger(userId, 1, 50);
    expect(customer.pagination.total).toBe(3);
    expect(customer.data.map((r) => r.type).sort()).toEqual([
      WalletLedgerType.CREDIT_FUND,
      WalletLedgerType.DEBIT_PURCHASE,
      WalletLedgerType.DEBIT_PURCHASE,
    ]);
    expect(customer.data.find((r) => r.type === WalletLedgerType.CREDIT_FUND)!.reference).toBe(
      refs.genuine,
    );

    const history = await live.service.getLedger(userId, 1, 50, 'admin');
    const rows = history.data;
    expect(history.pagination.total).toBe(11);
    const byRef = (ref: string, type: WalletLedgerType) =>
      rows.find((r) => r.reference === ref && r.type === type)!;

    expect(byRef(refs.genuine, WalletLedgerType.CREDIT_FUND).status).toBe('SUCCESS');
    for (const ref of [refs.dev1, refs.dev2, refs.dev3, refs.dev4]) {
      expect(byRef(ref, WalletLedgerType.CREDIT_FUND).status).toBe('REVERSED');
      const reversal = byRef(ref, WalletLedgerType.DEBIT_FUND_REVERSAL);
      expect(reversal.direction).toBe('debit');
      expect(reversal.label).toBe('WALLET FUNDING REVERSAL');
      expect(reversal.status).toBe('SUCCESS');
      expect(reversal.description).toBe(
        `Deposit was made in the DEV environment, not LIVE Original reference: ${ref}`,
      );
    }
    const purchases = rows.filter((r) => r.type === WalletLedgerType.DEBIT_PURCHASE);
    expect(purchases).toHaveLength(2);
    expect(purchases.every((p) => p.amount === 388.5)).toBe(true);

    const totalCredits = rows
      .filter((r) => r.direction === 'credit')
      .reduce((s, r) => s + r.amount, 0);
    const totalDebits = rows
      .filter((r) => r.direction === 'debit')
      .reduce((s, r) => s + r.amount, 0);
    expect(Math.round((totalCredits - totalDebits) * 100) / 100).toBe(1212);

    const events = live.db.tables.fundingEvent;
    expect(events.filter((e) => e.status === FundingEventStatus.REVERSED)).toHaveLength(4);
  });

  it('refuses a reversal that would make the balance negative', async () => {
    const { live, userId, walletId } = incidentWallet();
    live.wallet(userId)!.balance = 100;
    await expect(
      live.service.reverseFunding({
        providerRef: refs.dev1,
        reason: 'Deposit was made in DEV',
        adminId: 'admin-1',
        expectedWalletId: walletId,
      }),
    ).rejects.toThrow(/INSUFFICIENT_BALANCE/);
  });
});

describe('Instant check from the wallet page (no webhook)', () => {
  let merchant: Merchant;
  let live: ReturnType<typeof createServer>;
  beforeEach(() => {
    merchant = createMerchant(LIVE_MERCHANT);
    live = createServer('production', merchant);
  });

  it('credits the user own new deposit straight away', async () => {
    const l = await onboard(live);
    merchant.deposit(l.externalRef, 2000);
    const spy = jest.spyOn(merchant.channel, 'fundingHistory');

    const result = await live.service.checkFundingNow(l.userId);

    expect(spy).toHaveBeenCalledWith({
      page: 1,
      limit: 20,
      external_ref: l.externalRef,
    });
    expect(result).toMatchObject({ checked: true, credited: 1, balance: 1989 });
    expect(live.balance(l.userId)).toBe(1989);
    // The webhook or the cron arriving later never adds it twice.
    await live.service.reconcileFundingHistory();
    expect(live.balance(l.userId)).toBe(1989);
    expect(live.ledger(l.userId)).toHaveLength(1);
  });

  it('only touches the calling user deposits', async () => {
    const a = await onboard(live);
    const bId = await live.registerUser();
    await live.service.completeKyc(bId, { bvn: '22222220483' });
    merchant.deposit(live.wallet(bId)!.externalRef as string, 2000);

    const result = await live.service.checkFundingNow(a.userId);

    expect(result).toMatchObject({ credited: 0, balance: 0 });
    expect(live.balance(bId)).toBe(0);
    expect(live.db.tables.fundingEvent).toHaveLength(0);
  });

  it('still quarantines deposits with unproven ownership', async () => {
    const legacyRef = 'cfd3abdf-f6e0-4f10-bc3b-8078c5f81a25';
    const accounts = merchant.seedCustomer(
      legacyRef,
      BVN,
      new Date('2026-09-28T13:06:22Z'),
    );
    merchant.deposit(legacyRef, 5000, new Date('2026-10-06T05:39:09Z'));
    live.db.tables.vtugateCustomerMap.push({
      bvnHash: crypto.createHash('sha256').update(BVN).digest('hex'),
      externalRef: legacyRef,
      accounts,
      updatedAt: new Date(),
    });
    const userId = await live.registerUser();
    await live.service.completeKyc(userId, { bvn: BVN });

    const result = await live.service.checkFundingNow(userId);

    expect(result).toMatchObject({ credited: 0, balance: 0 });
    expect(live.db.tables.fundingEvent[0].status).toBe(
      FundingEventStatus.QUARANTINED,
    );
  });

  it('calls VTUGate at most once per user every 10 seconds', async () => {
    const l = await onboard(live);
    const spy = jest.spyOn(merchant.channel, 'fundingHistory');
    await live.service.checkFundingNow(l.userId);
    const second = await live.service.checkFundingNow(l.userId);
    expect(second.checked).toBe(false);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('does nothing on DEV when DEV uses the production merchant', async () => {
    const dev = createServer('development', merchant);
    const userId = await dev.registerUser();
    const spy = jest.spyOn(merchant.channel, 'fundingHistory');
    const result = await dev.service.checkFundingNow(userId);
    expect(result.checked).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });
});
