/**
 * End-to-end checks for VTUGATE `resale_price` on data, cable, and education.
 *
 * Real services: DataService, CableService, EducationService,
 * PricingMarkupService, FulfillmentService, PurchasePaymentCollector,
 * VtuGateProvider. Faked: HTTP (axios), Prisma, and the wallet. Assertions
 * read the exact body posted to VTUGATE.
 */
import axios from 'axios';
import { BadRequestException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { WalletLedgerType } from '@prisma/client';
import { CableService } from 'src/cable/cable.service';
import { DataService } from 'src/data/data.service';
import { EducationService } from 'src/education/education.service';
import { VtuGateProvider } from 'src/integrations/vtugate.provider';
import { PricingMarkupService } from 'src/pricing/pricing-markup.service';
import { ledgerBalanceFromRows } from 'src/wallet/wallet-ledger.util';
import { FulfillmentService } from './fulfillment.service';
import { PurchasePaymentCollector } from './purchase-payment.collector';

jest.mock('axios');
// eslint-disable-next-line @typescript-eslint/unbound-method
const mockedPost = axios.post as jest.Mock;

// Example plan: base price 678, face value 700.
const BASE = 678;
const FACE = 700;

type Row = Record<string, any>;

type World = {
  txs: Row[];
  ledger: Row[];
  markups: Row[];
  posts: { path: string; body: Record<string, string> }[];
  buyResponse: (path: string) => unknown;
};

function okBuy(extra: Record<string, unknown> = {}) {
  return {
    status: true,
    message: 'Transaction successful',
    data: { transaction_id: 'vtg_1', provider_status: true, ...extra },
  };
}

function failedBuy() {
  return {
    status: false,
    message: 'Transaction failed',
    data: { provider_status: false },
  };
}

function vtugateResponse(
  world: World,
  path: string,
  body: Record<string, string>,
) {
  if (path.endsWith('/fetchservices')) {
    const byType: Record<string, unknown[]> = {
      data: [{ service_id: '1', network_name: 'MTN', data_type: 'SME' }],
      tv: [{ service_id: '20', network_name: 'DSTV', name: 'DSTV' }],
      education: [
        {
          service_id: '136',
          service_name: 'WAEC',
          provider: 'waec',
          product_code: 'waec_pin',
        },
      ],
      airtime: [{ service_id: '5', network_name: 'MTN' }],
      electricity: [{ service_id: '9', disco: 'ikeja', name: 'Ikeja' }],
    };
    return { status: true, data: byType[body.service_type] ?? [] };
  }
  if (path.endsWith('/fetchdataplans')) {
    if (body.service_id === '1') {
      return {
        status: true,
        data: [{ code: 'mtn-1gb', name: '1GB', price: BASE, face_value: FACE }],
      };
    }
    if (body.service_id === '20') {
      return {
        status: true,
        data: [
          {
            plan_code: 'dstv-yanga',
            name: 'Yanga',
            price: BASE,
            face_value: FACE,
          },
        ],
      };
    }
    return { status: true, data: [] };
  }
  if (path.endsWith('/geteducationtypeprice')) {
    return {
      status: true,
      message: 'ok',
      data: { type: 'waec', price: BASE, face_value: FACE },
    };
  }
  if (path.endsWith('/transactionstatus')) {
    return okBuy();
  }
  return world.buyResponse(path);
}

function makeWorld() {
  const world: World = {
    txs: [],
    ledger: [
      {
        type: WalletLedgerType.CREDIT_FUND,
        amount: 50_000,
        transactionId: null,
      },
    ],
    markups: [],
    posts: [],
    buyResponse: () => okBuy(),
  };

  mockedPost.mockReset();
  mockedPost.mockImplementation((url: string, params: URLSearchParams) => {
    const path = new URL(url).pathname;
    const body = Object.fromEntries(params.entries());
    world.posts.push({ path, body });
    return Promise.resolve({
      status: 200,
      data: vtugateResponse(world, path, body),
    });
  });

  const find = (where: Row) => world.txs.find((t) => t.id === where.id) ?? null;
  const prisma: any = {
    user: {
      findUnique: () =>
        Promise.resolve({
          id: 'u1',
          email: 'u@example.com',
          firstName: 'Ada',
          lastName: 'Obi',
          phone: '08031234567',
        }),
    },
    pricingMarkup: {
      findMany: ({ where }: { where: Row }) =>
        Promise.resolve(
          world.markups.filter((m) => m.serviceType === where.serviceType),
        ),
    },
    transaction: {
      create: ({ data }: { data: Row }) => {
        const row = {
          id: `t${world.txs.length + 1}`,
          createdAt: new Date(),
          providerAmount: null,
          faceValue: null,
          markupPercent: null,
          providerCommission: null,
          batchReference: null,
          ...data,
        };
        world.txs.push(row);
        return Promise.resolve({ ...row });
      },
      findUnique: ({ where }: { where: Row }) => {
        const row = find(where);
        return Promise.resolve(row ? { ...row } : null);
      },
      findFirst: () => Promise.resolve(null),
      findMany: () => Promise.resolve([]),
      update: ({ where, data }: { where: Row; data: Row }) => {
        const row = find(where);
        Object.assign(row!, data);
        return Promise.resolve({ ...row });
      },
      updateMany: () => Promise.resolve({ count: 0 }),
    },
    walletLedger: {
      count: ({ where }: { where: Row }) =>
        Promise.resolve(
          world.ledger.filter(
            (l) =>
              l.transactionId === where.transactionId && l.type === where.type,
          ).length,
        ),
      findFirst: ({ where }: { where: Row }) =>
        Promise.resolve(
          world.ledger.find(
            (l) =>
              l.transactionId === where.transactionId && l.type === where.type,
          ) ?? null,
        ),
    },
  };

  const wallet: any = {
    debitPurchase: jest.fn(({ amount, transactionId }) => {
      world.ledger.push({
        type: WalletLedgerType.DEBIT_PURCHASE,
        amount,
        transactionId,
      });
      return Promise.resolve();
    }),
    creditRefund: jest.fn(({ amount, transactionId }) => {
      world.ledger.push({
        type: WalletLedgerType.CREDIT_REFUND,
        amount,
        transactionId,
      });
      return Promise.resolve();
    }),
  };

  const config = {
    get: (key: string) => (key === 'VTUGATE_API_KEY' ? 'test-key' : undefined),
  } as unknown as ConfigService;
  const vtugate = new VtuGateProvider(config);
  const resolver: any = {
    getActiveProviderName: () => Promise.resolve('VTUGATE'),
    getProvider: () => Promise.resolve(vtugate),
  };
  const pricing = new PricingMarkupService(prisma);
  const fulfillment = new FulfillmentService(prisma, resolver, pricing, wallet);
  const paystack: any = {
    initializePayment: jest.fn(() =>
      Promise.resolve({ authorization_url: 'https://checkout.example/pay' }),
    ),
  };
  const collector = new PurchasePaymentCollector(fulfillment, paystack, prisma);

  return {
    world,
    prisma,
    wallet,
    paystack,
    pricing,
    fulfillment,
    data: new DataService(prisma, resolver, pricing, collector),
    cable: new CableService(prisma, fulfillment, resolver, pricing),
    education: new EducationService(prisma, resolver, fulfillment, pricing),
    buyBody: (suffix: string) =>
      world.posts.filter((p) => p.path.endsWith(suffix)).at(-1)?.body,
    debits: () =>
      world.ledger.filter((l) => l.type === WalletLedgerType.DEBIT_PURCHASE),
  };
}

function setMarkup(
  world: World,
  serviceType: string,
  provider: string,
  markupPercent: number,
) {
  world.markups.push({ serviceType, provider, markupPercent });
}

const dataDto = (amount: number) => ({
  provider: 'mtn',
  phone: '08031234567',
  planId: 'mtn-1gb',
  serviceId: '1',
  amount,
});

const cableDto = (amount: number) => ({
  provider: 'dstv',
  smartcardNumber: '1234567890',
  productCode: 'dstv-yanga',
  serviceId: '20',
  amount,
});

const educationDto = (amount: number, quantity = 1) => ({
  serviceId: '136',
  productCode: 'waec_pin',
  phone: '08031234567',
  quantity,
  amount,
});

beforeAll(() => {
  Logger.overrideLogger(false);
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterAll(() => {
  jest.restoreAllMocks();
});

describe('VTUGATE resale_price — data', () => {
  it('0% markup: customer pays face value, amount = base, resale_price = face value', async () => {
    const t = makeWorld();
    setMarkup(t.world, 'DATA', 'mtn', 0);

    const catalog = (await t.data.getPlans('mtn', '1')) as { data: Row[] };
    expect(catalog.data[0].finalPrice).toBe(FACE);
    expect(catalog.data[0].basePrice).toBe(BASE);

    const res = await t.data.create(dataDto(FACE), 'u1');

    expect(t.buyBody('/buydata')).toMatchObject({
      amount: '678',
      resale_price: '700',
    });
    expect(t.debits()).toEqual([expect.objectContaining({ amount: FACE })]);
    const tx = t.world.txs[0];
    expect(tx).toMatchObject({
      amount: FACE,
      status: 'SUCCESS',
      providerAmount: BASE,
      faceValue: FACE,
      markupPercent: 0,
      profitAmount: 22,
    });
    expect(res.status).toBe('SUCCESS');
  });

  it('3.5% markup: amount = 678, resale_price = 701.73 (above face value 700)', async () => {
    const t = makeWorld();
    setMarkup(t.world, 'DATA', 'mtn', 3.5);

    const catalog = (await t.data.getPlans('mtn', '1')) as { data: Row[] };
    const shown = catalog.data[0].finalPrice;
    expect(shown).toBe(701.73);

    await t.data.create(dataDto(shown), 'u1');

    const body = t.buyBody('/buydata')!;
    expect(body).toMatchObject({ amount: '678', resale_price: '701.73' });
    expect(Number(body.resale_price)).toBeGreaterThan(FACE);
    expect(t.debits()).toEqual([expect.objectContaining({ amount: 701.73 })]);
    expect(t.world.txs[0]).toMatchObject({
      amount: 701.73,
      providerAmount: BASE,
      markupPercent: 3.5,
      profitAmount: 23.73,
      status: 'SUCCESS',
    });
  });

  it('collects the same customer price through Flutterwave', async () => {
    const t = makeWorld();
    setMarkup(t.world, 'DATA', 'mtn', 3.5);
    const prev = process.env.PURCHASE_PAYMENT_METHOD;
    process.env.PURCHASE_PAYMENT_METHOD = 'flutterwave';
    try {
      await t.data.create(dataDto(701.73), 'u1');
    } finally {
      process.env.PURCHASE_PAYMENT_METHOD = prev;
    }
    expect(t.paystack.initializePayment).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 701.73 }),
    );
    expect(t.world.txs[0]).toMatchObject({
      amount: 701.73,
      providerAmount: BASE,
    });
    expect(t.buyBody('/buydata')).toBeUndefined();

    // Flutterwave webhook later runs fulfillment from the stored row.
    t.world.txs[0].paymentStatus = 'PAID';
    await t.fulfillment.processTransactionFulfillment({ ...t.world.txs[0] });
    expect(t.buyBody('/buydata')).toMatchObject({
      amount: '678',
      resale_price: '701.73',
    });
  });

  it('rejects a client amount that already had markup applied again (no double markup)', async () => {
    const t = makeWorld();
    setMarkup(t.world, 'DATA', 'mtn', 3.5);
    const doubled = Math.round(701.73 * 1.035 * 100) / 100;

    await expect(t.data.create(dataDto(doubled), 'u1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(t.world.txs).toHaveLength(0);
    expect(t.debits()).toHaveLength(0);
    expect(t.buyBody('/buydata')).toBeUndefined();
  });

  it('rejects an amount below the quoted price and an unknown plan', async () => {
    const t = makeWorld();
    setMarkup(t.world, 'DATA', 'mtn', 0);
    await expect(t.data.create(dataDto(BASE), 'u1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      t.data.create({ ...dataDto(FACE), planId: 'missing' }, 'u1'),
    ).rejects.toThrow('Could not confirm the current price');
    expect(t.debits()).toHaveLength(0);
  });

  it('refunds the full customer price when VTUGATE fails the buy', async () => {
    const t = makeWorld();
    setMarkup(t.world, 'DATA', 'mtn', 3.5);
    t.world.buyResponse = () => failedBuy();

    await t.data.create(dataDto(701.73), 'u1');

    expect(t.buyBody('/buydata')).toMatchObject({
      amount: '678',
      resale_price: '701.73',
    });
    expect(t.wallet.creditRefund).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 701.73 }),
    );
    const tx = t.world.txs[0];
    expect(tx.status).toBe('REFUNDED');
    expect(tx.profitAmount).toBeNull();
    expect(tx.providerCommission).toBeNull();
    expect(ledgerBalanceFromRows(t.world.ledger as any)).toBe(50_000);
  });

  it('keeps a pending buy on retry and resends the same amounts', async () => {
    const t = makeWorld();
    setMarkup(t.world, 'DATA', 'mtn', 3.5);
    t.world.buyResponse = () => ({
      status: true,
      message: 'Transaction processing',
      data: { transaction_status: 'processing' },
    });

    await t.data.create(dataDto(701.73), 'u1');
    const tx = t.world.txs[0];
    expect(['RETRY', 'PROCESSING']).toContain(tx.status);
    expect(tx.profitAmount ?? null).toBeNull();

    // Cron retry: same stored base, same resale price.
    t.world.buyResponse = () => okBuy();
    await t.fulfillment.processTransactionFulfillment({
      ...tx,
      status: 'RETRY',
    });
    const buys = t.world.posts.filter((p) => p.path.endsWith('/buydata'));
    expect(buys).toHaveLength(2);
    for (const b of buys) {
      expect(b.body).toMatchObject({ amount: '678', resale_price: '701.73' });
    }
    expect(t.debits()).toHaveLength(1);
  });

  it('records VTUGATE commission once, separately from CrediNet profit', async () => {
    const t = makeWorld();
    setMarkup(t.world, 'DATA', 'mtn', 3.5);
    t.world.buyResponse = () => okBuy({ amount: BASE, commission_amount: 5 });

    await t.data.create(dataDto(701.73), 'u1');
    const tx = t.world.txs[0];
    expect(tx.providerCommission).toBe(5);
    expect(tx.profitAmount).toBe(23.73);

    // A second success report for the same row does not change either value.
    await t.fulfillment.processTransactionFulfillment({ ...tx });
    expect(t.world.txs[0].providerCommission).toBe(5);
    expect(t.world.txs[0].profitAmount).toBe(23.73);
  });
});

describe('VTUGATE resale_price — cable', () => {
  it('3.5% markup: amount = 678, resale_price = 701.73, wallet debit matches', async () => {
    const t = makeWorld();
    setMarkup(t.world, 'CABLE', 'dstv', 3.5);

    const catalog = (await t.cable.getPlans('dstv')) as { data: Row[] };
    expect(catalog.data[0].price).toBe(701.73);

    await t.cable.create(cableDto(701.73), 'u1');

    expect(t.buyBody('/buycabletv')).toMatchObject({
      amount: '678',
      resale_price: '701.73',
      plan_code: 'dstv-yanga',
    });
    expect(t.debits()).toEqual([expect.objectContaining({ amount: 701.73 })]);
    expect(t.world.txs[0]).toMatchObject({
      amount: 701.73,
      providerAmount: BASE,
      status: 'SUCCESS',
      profitAmount: 23.73,
    });
  });

  it('0% markup charges face value', async () => {
    const t = makeWorld();
    setMarkup(t.world, 'CABLE', 'dstv', 0);
    await t.cable.create(cableDto(FACE), 'u1');
    expect(t.buyBody('/buycabletv')).toMatchObject({
      amount: '678',
      resale_price: '700',
    });
    expect(t.debits()).toEqual([expect.objectContaining({ amount: FACE })]);
  });
});

describe('VTUGATE resale_price — education', () => {
  it('3.5% markup: amount = 678, resale_price = 701.73', async () => {
    const t = makeWorld();
    setMarkup(t.world, 'EDUCATION', 'waec', 3.5);

    const price = (await t.education.getPrice('136')) as { data: Row[] };
    expect(price.data[0].price).toBe(701.73);

    await t.education.create(educationDto(701.73) as any, 'u1');

    expect(t.buyBody('/buyeducation')).toMatchObject({
      amount: '678',
      resale_price: '701.73',
      quantity: '1',
      product_code: 'waec_pin',
    });
    expect(t.debits()).toEqual([expect.objectContaining({ amount: 701.73 })]);
    expect(t.world.txs[0]).toMatchObject({
      providerAmount: BASE,
      status: 'SUCCESS',
    });
  });

  it('prices quantity per unit, matching the checkout total', async () => {
    const t = makeWorld();
    setMarkup(t.world, 'EDUCATION', 'waec', 3.5);
    // UI: unit 701.73 × 3 = 2105.19 (not 678 × 3 × 1.035 = 2105.18).
    await t.education.create(educationDto(2105.19, 3) as any, 'u1');
    expect(t.buyBody('/buyeducation')).toMatchObject({
      amount: '2034',
      resale_price: '2105.19',
      quantity: '3',
    });
    expect(t.debits()).toEqual([expect.objectContaining({ amount: 2105.19 })]);
  });

  it('0% markup charges face value × quantity', async () => {
    const t = makeWorld();
    setMarkup(t.world, 'EDUCATION', 'waec', 0);
    await t.education.create(educationDto(1400, 2) as any, 'u1');
    expect(t.buyBody('/buyeducation')).toMatchObject({
      amount: '1356',
      resale_price: '1400',
    });
  });
});

describe('Airtime and electricity are unchanged', () => {
  async function fulfill(t: ReturnType<typeof makeWorld>, data: Row) {
    const tx = await t.prisma.transaction.create({
      data: {
        userId: 'u1',
        reference: `tx_${data.type}`,
        status: 'PENDING',
        paymentStatus: 'PAID',
        phone: '08031234567',
        ...data,
      },
    });
    await t.fulfillment.processTransactionFulfillment(tx);
  }

  it('airtime sends the reversed provider amount and no resale_price', async () => {
    const t = makeWorld();
    setMarkup(t.world, 'AIRTIME', 'mtn', 5);
    await fulfill(t, { type: 'AIRTIME', provider: 'mtn', amount: 1050 });
    const body = t.buyBody('/buyairtime')!;
    expect(body.amount).toBe('1000');
    expect(body).not.toHaveProperty('resale_price');
  });

  it('electricity sends the reversed provider amount and no resale_price', async () => {
    const t = makeWorld();
    setMarkup(t.world, 'ELECTRICITY', 'ikeja', 0);
    await fulfill(t, {
      type: 'ELECTRICITY',
      provider: 'ikeja',
      amount: 1000,
      meterNumber: '45012345678',
    });
    const body = t.buyBody('/buyelectricity')!;
    expect(body.amount).toBe('1000');
    expect(body).not.toHaveProperty('resale_price');
  });

  it('airtime ignores a stored providerAmount (only resale services use it)', async () => {
    const t = makeWorld();
    setMarkup(t.world, 'AIRTIME', 'mtn', 5);
    await fulfill(t, {
      type: 'AIRTIME',
      provider: 'mtn',
      amount: 1050,
      providerAmount: 999,
    });
    expect(t.buyBody('/buyairtime')!.amount).toBe('1000');
  });

  it('persists both electricity token and units when buyelectricity returns both', async () => {
    const t = makeWorld();
    setMarkup(t.world, 'ELECTRICITY', 'ikeja', 0);
    t.world.buyResponse = () => ({
      status: true,
      message: 'Electricity purchase was successful',
      data: {
        provider_status: true,
        description: 'ibedc prepaid electricity purchase',
        token: '1234-3456-2345-3455',
        units: '61.2kwH',
        payment_used_for: null,
        debt_amount: null,
        debt_before: null,
        debt_remaining: null,
        customer_name: 'JOHN DOE',
        customer_address: '15 ALLEN AVENUE, IKEJA, LAGOS',
        disco: 'ibedc',
        provider_message: 'Purchase successful',
        provider_name: 'vtugate',
        external_reference: 'ELEC321XYZ',
        commission_type: 'flat',
        commission_percentage: 50,
        commission_amount: 50,
        transaction_id: 45234,
      },
    });

    await fulfill(t, {
      type: 'ELECTRICITY',
      provider: 'ikeja',
      amount: 5000,
      meterNumber: '45012345678',
    });

    const tx = t.world.txs[0];
    expect(tx.status).toBe('SUCCESS');
    expect(tx.token).toBe('1234-3456-2345-3455');
    expect(tx.units).toBe('61.2 kWh');
    expect(tx.meterCustomerName).toBe('JOHN DOE');
    expect(tx.serviceAddress).toBe('15 ALLEN AVENUE, IKEJA, LAGOS');
  });
});
