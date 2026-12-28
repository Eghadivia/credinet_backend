import {
  computeFinalPrice,
  computeResaleCustomerPrice,
  providersMatch,
  toProviderAmount,
  withCustomerPrices,
} from './pricing-markup.util';

describe('pricing-markup.util', () => {
  it('adds percent markup to the base amount', () => {
    expect(computeFinalPrice(1000, 5)).toBe(1050);
    expect(computeFinalPrice(1000, 0)).toBe(1000);
    expect(computeFinalPrice(1000, null)).toBe(1000);
  });

  it('does not apply markup twice when reversing then reapplying', () => {
    const base = 4400;
    const percent = 2.5;
    const customer = computeFinalPrice(base, percent)!;
    const provider = toProviderAmount(customer, percent)!;
    expect(provider).toBe(base);
    expect(computeFinalPrice(provider, percent)).toBe(customer);
  });

  it('matches catalog provider names to purchase slugs', () => {
    expect(providersMatch('mtn', 'MTN Nigeria')).toBe(true);
    expect(providersMatch('dstv', 'dstv')).toBe(true);
    expect(providersMatch('9mobile', 'etisalat')).toBe(true);
    expect(providersMatch('mtn', 'airtel')).toBe(false);
  });

  it('marks up VTUGATE price and leaves face value unchanged', () => {
    const result = withCustomerPrices(
      {
        data: [{ name: '500MB', price: 98, face_value: 99.64 }],
      },
      5,
    ) as {
      data: Array<{
        price: number;
        basePrice: number;
        finalPrice: number;
        face_value: number;
        faceValue: number;
      }>;
    };

    expect(result.data[0].basePrice).toBe(98);
    expect(result.data[0].finalPrice).toBe(102.9);
    expect(result.data[0].price).toBe(102.9);
    expect(result.data[0].face_value).toBe(99.64);
    expect(result.data[0].faceValue).toBe(99.64);
  });

  it('puts customer price on catalog items without dropping the base', () => {
    const result = withCustomerPrices(
      {
        data: [{ name: '1GB', price: '1000' }],
      },
      5,
    ) as {
      data: Array<{ price: string; basePrice: number; finalPrice: number }>;
    };

    expect(result.data[0].basePrice).toBe(1000);
    expect(result.data[0].finalPrice).toBe(1050);
    expect(result.data[0].price).toBe('1050');
  });

  it('resale services: 0% markup shows face value, >0% marks up the base', () => {
    const catalog = {
      data: [
        { name: '1GB', price: '678', face_value: 700 },
        { name: 'no face', price: 500 },
      ],
    };
    const zero = withCustomerPrices(catalog, 0, {
      faceValueAtZeroMarkup: true,
    }) as { data: Array<Record<string, unknown>> };
    expect(zero.data[0]).toMatchObject({
      basePrice: 678,
      finalPrice: 700,
      price: '700',
    });
    expect(zero.data[1]).toMatchObject({
      basePrice: 500,
      finalPrice: 500,
      price: 500,
    });

    const marked = withCustomerPrices(catalog, 3.5, {
      faceValueAtZeroMarkup: true,
    }) as { data: Array<Record<string, unknown>> };
    expect(marked.data[0]).toMatchObject({
      basePrice: 678,
      finalPrice: 701.73,
    });
  });

  it('other services: 0% markup leaves the price unchanged', () => {
    const plain = withCustomerPrices(
      { data: [{ price: 678, face_value: 700 }] },
      0,
    ) as { data: Array<Record<string, unknown>> };
    expect(plain.data[0]).toMatchObject({ finalPrice: 678, price: 678 });
  });

  it('computeResaleCustomerPrice follows the zero-markup face value rule', () => {
    expect(computeResaleCustomerPrice(678, 0, 700)).toBe(700);
    expect(computeResaleCustomerPrice(678, 3.5, 700)).toBe(701.73);
    expect(computeResaleCustomerPrice(678, 0, null)).toBe(678);
    expect(computeResaleCustomerPrice(null, 0, 700)).toBe(700);
  });
});
