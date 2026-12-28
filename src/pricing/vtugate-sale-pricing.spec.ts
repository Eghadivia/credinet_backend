import { WalletLedgerType } from '@prisma/client';
import { ledgerBalanceFromRows } from 'src/wallet/wallet-ledger.util';
import { clearedProfitPatch } from './profit-snapshot';
import {
  findCatalogPlan,
  matchesQuotedPrice,
  mergeProviderCommission,
  quoteCustomerPrice,
  quoteResalePurchase,
  storedResaleSnapshot,
  readProviderCommission,
  reconcileVtugateSale,
  vtugatePurchaseAmounts,
} from './vtugate-sale-pricing';

describe('VTUGATE sale pricing', () => {
  it('calculates a percentage markup from price, not face value', () => {
    const quote = quoteCustomerPrice(98, 5);
    expect(quote.markupAmount).toBe(4.9);
    expect(quote.customerPrice).toBe(102.9);

    const sale = reconcileVtugateSale({
      customerPrice: quote.customerPrice,
      catalogPrice: 98,
      faceValue: 99.64,
      chargedAmount: 98,
      commissionAmount: 1.64,
    });

    expect(sale.price).toBe(98);
    expect(sale.faceValue).toBe(99.64);
    expect(sale.markupAmount).toBe(4.9);
    expect(sale.customerPrice).toBe(102.9);
    expect(sale.providerDebitAmount).toBe(98);
    expect(sale.providerCommission).toBe(1.64);
    expect(sale.credinetProfit).toBe(4.9);
    expect(sale.credinetProfit).not.toBeCloseTo(1.64, 2);
    expect(sale.credinetProfit + sale.providerCommission).not.toBe(
      sale.markupAmount,
    );
  });

  it('charges face value when the markup is zero', () => {
    const quote = quoteCustomerPrice(678, 0, 700);
    expect(quote.customerPrice).toBe(700);
    expect(quote.markupAmount).toBe(22);
    // No face value known: falls back to the base price.
    expect(quoteCustomerPrice(678, 0).customerPrice).toBe(678);
    expect(quoteCustomerPrice(678, 0, null).customerPrice).toBe(678);
  });

  it('does not invent provider commission from the face-value spread', () => {
    expect(readProviderCommission({ face_value: 99.64, price: 98 })).toBeNull();
    expect(readProviderCommission({ commission_amount: 0 })).toBe(0);

    const sale = reconcileVtugateSale({
      customerPrice: 102.9,
      catalogPrice: 98,
      faceValue: 99.64,
      chargedAmount: 98,
      commissionAmount: 0,
    });
    expect(sale.providerCommission).toBe(0);
    expect(sale.credinetProfit).toBe(4.9);
  });

  it('nets a gross face-value debit so the spread is not profit and is not added twice', () => {
    const sale = reconcileVtugateSale({
      customerPrice: 102.9,
      catalogPrice: 98,
      faceValue: 99.64,
      chargedAmount: 99.64,
      commissionAmount: 1.64,
    });
    expect(sale.providerDebitAmount).toBe(98);
    expect(sale.providerCommission).toBe(1.64);
    expect(sale.credinetProfit).toBe(4.9);
  });

  it('keeps the first commission when a duplicate webhook arrives', () => {
    const first = mergeProviderCommission(null, 1.64);
    let recorded = 0;
    if (!first.duplicate && first.amount != null) {
      recorded += first.amount;
    }
    const again = mergeProviderCommission(first.amount, 1.64);
    if (!again.duplicate && again.amount != null) {
      recorded += again.amount;
    }
    expect(again.duplicate).toBe(true);
    expect(recorded).toBe(1.64);
    expect(clearedProfitPatch()).toEqual({
      profitAmount: null,
      providerCommission: null,
    });
  });

  it('debits the customer wallet for the marked-up price only', () => {
    const balance = ledgerBalanceFromRows([
      { type: WalletLedgerType.CREDIT_FUND, amount: 500 },
      { type: WalletLedgerType.DEBIT_PURCHASE, amount: 102.9 },
    ]);
    expect(balance).toBe(397.1);
    const refunded = ledgerBalanceFromRows([
      { type: WalletLedgerType.CREDIT_FUND, amount: 500 },
      { type: WalletLedgerType.DEBIT_PURCHASE, amount: 102.9 },
      { type: WalletLedgerType.CREDIT_REFUND, amount: 102.9 },
    ]);
    expect(refunded).toBe(500);
  });

  describe.each([
    {
      service: 'AIRTIME',
      price: 100,
      faceValue: null,
      percent: 5,
      commission: 3,
      charged: 100,
      body: { amount: 100 },
    },
    {
      service: 'DATA',
      price: 98,
      faceValue: 99.64,
      percent: 5,
      commission: 1.64,
      charged: 98,
      body: { amount: 98, resale_price: 102.9 },
    },
    {
      service: 'ELECTRICITY',
      price: 1000,
      faceValue: null,
      percent: 1.2,
      commission: 7,
      charged: 1000,
      body: { amount: 1000 },
    },
    {
      service: 'CABLE',
      price: 2950,
      faceValue: 2950,
      percent: 5,
      commission: 100,
      charged: 2950,
      body: { amount: 2950, resale_price: 3097.5 },
    },
    {
      service: 'EDUCATION',
      price: 864.5,
      faceValue: 950,
      percent: 5,
      commission: 85.5,
      charged: 864.5,
      body: { amount: 864.5, resale_price: 907.73 },
    },
  ])('$service', (row) => {
    const quote = quoteCustomerPrice(row.price, row.percent, row.faceValue);

    it('marks up the provider price and sends the supported buy amounts', () => {
      expect(quote.customerPrice).toBeGreaterThan(row.price);
      expect(
        vtugatePurchaseAmounts(row.service, row.price, quote.customerPrice),
      ).toEqual(row.body);
      if (row.service === 'AIRTIME' || row.service === 'ELECTRICITY') {
        expect(row.body).not.toHaveProperty('resale_price');
      }
    });

    it('keeps provider commission separate from CrediNet profit', () => {
      const sale = reconcileVtugateSale({
        customerPrice: quote.customerPrice,
        catalogPrice: row.price,
        faceValue: row.faceValue,
        chargedAmount: row.charged,
        commissionAmount: row.commission,
      });
      expect(sale.markupAmount).toBe(quote.markupAmount);
      expect(sale.providerCommission).toBe(row.commission);
      expect(sale.credinetProfit).toBe(quote.markupAmount);
      expect(sale.credinetProfit).not.toBe(sale.providerCommission);
      if (row.faceValue != null && row.faceValue !== row.price) {
        expect(sale.markupAmount).not.toBeCloseTo(row.faceValue - row.price, 2);
      }
    });
  });

  describe('resale_price (base 678, face value 700)', () => {
    it('0% markup: customer price is face value, amount stays the base', () => {
      const q = quoteResalePurchase({
        price: 678,
        faceValue: 700,
        markupPercent: 0,
      });
      expect(q).toEqual({
        basePrice: 678,
        faceValue: 700,
        markupPercent: 0,
        markupAmount: 22,
        customerPrice: 700,
      });
      expect(
        vtugatePurchaseAmounts('DATA', q.basePrice, q.customerPrice),
      ).toEqual({
        amount: 678,
        resale_price: 700,
      });
    });

    it('3.5% markup: 678 + 23.73 = 701.73, above face value and not capped', () => {
      const q = quoteResalePurchase({
        price: 678,
        faceValue: 700,
        markupPercent: 3.5,
      });
      expect(q.markupAmount).toBe(23.73);
      expect(q.customerPrice).toBe(701.73);
      expect(q.customerPrice).toBeGreaterThan(700);
      for (const service of ['DATA', 'CABLE', 'EDUCATION']) {
        expect(
          vtugatePurchaseAmounts(service, q.basePrice, q.customerPrice),
        ).toEqual({
          amount: 678,
          resale_price: 701.73,
        });
      }
    });

    it('rounds to kobo and keeps a string markup the same as a number', () => {
      expect(
        quoteResalePurchase({ price: 678, markupPercent: '3.5' }).customerPrice,
      ).toBe(701.73);
      // 99.99 × 1.025 = 102.48975 → 102.49
      expect(
        quoteResalePurchase({ price: 99.99, markupPercent: 2.5 }).customerPrice,
      ).toBe(102.49);
      // Floating-point sum stays exact to two decimals.
      const q = quoteResalePurchase({ price: 0.1 + 0.2, markupPercent: 0 });
      expect(q.customerPrice).toBe(0.3);
    });

    it('treats negative or invalid markup as zero (face value)', () => {
      expect(
        quoteResalePurchase({ price: 678, faceValue: 700, markupPercent: -5 })
          .customerPrice,
      ).toBe(700);
      expect(
        quoteResalePurchase({
          price: 678,
          faceValue: 700,
          markupPercent: 'abc',
        }).customerPrice,
      ).toBe(700);
    });

    it('prices quantity per unit so the total matches the per-unit display', () => {
      const q = quoteResalePurchase({
        price: 678,
        faceValue: 700,
        markupPercent: 3.5,
        quantity: 3,
      });
      expect(q.basePrice).toBe(2034);
      expect(q.faceValue).toBe(2100);
      expect(q.customerPrice).toBe(2105.19);
    });

    it('matches the client amount only when it equals the quote', () => {
      const q = quoteResalePurchase({
        price: 678,
        faceValue: 700,
        markupPercent: 3.5,
      });
      expect(matchesQuotedPrice(701.73, q)).toBe(true);
      expect(matchesQuotedPrice('701.73', q)).toBe(true);
      expect(matchesQuotedPrice(678, q)).toBe(false);
      // Marked up twice.
      expect(matchesQuotedPrice(726.29, q)).toBe(false);
      expect(matchesQuotedPrice(undefined, q)).toBe(false);
    });

    it('finds the raw catalog plan by any plan code field', () => {
      const catalog = {
        data: [
          { id: 9, planId: 'glo-1', price: '500', face_value: '520' },
          { code: 'mtn-1gb', price: 678, face_value: 700 },
          { tarrifTypeId: 'MTN-T1', price: 300 },
        ],
      };
      expect(findCatalogPlan(catalog, 'mtn-1gb')).toEqual({
        price: 678,
        faceValue: 700,
      });
      expect(findCatalogPlan(catalog, 'glo-1')).toEqual({
        price: 500,
        faceValue: 520,
      });
      expect(findCatalogPlan(catalog, 9)).toEqual({
        price: 500,
        faceValue: 520,
      });
      expect(findCatalogPlan(catalog, 'MTN-T1')).toEqual({
        price: 300,
        faceValue: null,
      });
      expect(findCatalogPlan(catalog, 'nope')).toBeNull();
      expect(findCatalogPlan(catalog, '')).toBeNull();
      expect(
        findCatalogPlan({ data: [{ code: 'x', price: 0 }] }, 'x'),
      ).toBeNull();
    });

    it('reads the stored base for resale services only', () => {
      expect(
        storedResaleSnapshot({
          type: 'DATA',
          amount: 701.73,
          providerAmount: 678,
          markupPercent: 3.5,
        }),
      ).toEqual({
        customerAmount: 701.73,
        providerAmount: 678,
        markupPercent: 3.5,
        profitAmount: 23.73,
      });
      expect(
        storedResaleSnapshot({
          type: 'CABLE',
          amount: 700,
          providerAmount: 678,
        }),
      ).toEqual({
        customerAmount: 700,
        providerAmount: 678,
        markupPercent: 0,
        profitAmount: 22,
      });
      expect(
        storedResaleSnapshot({
          type: 'AIRTIME',
          amount: 1050,
          providerAmount: 1000,
        }),
      ).toBeNull();
      expect(
        storedResaleSnapshot({
          type: 'ELECTRICITY',
          amount: 1000,
          providerAmount: 1000,
        }),
      ).toBeNull();
      expect(
        storedResaleSnapshot({
          type: 'DATA',
          amount: 700,
          providerAmount: null,
        }),
      ).toBeNull();
    });

    it('never adds resale_price for airtime or electricity', () => {
      expect(vtugatePurchaseAmounts('AIRTIME', 1000, 1050)).toEqual({
        amount: 1000,
      });
      expect(vtugatePurchaseAmounts('ELECTRICITY', 1000, 1012)).toEqual({
        amount: 1000,
      });
    });
  });
});
