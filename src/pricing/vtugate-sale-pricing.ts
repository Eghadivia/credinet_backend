/* eslint-disable eqeqeq */

import { pickNumber } from 'src/integrations/vtugate-response.util';
import {
  computeResaleCustomerPrice,
  parseMarkupPercent,
} from './pricing-markup.util';
import { roundMoney, type ProfitSnapshot } from './profit-snapshot';

/** Services whose buy contract accepts `resale_price` (managed customers). */
export const VTUGATE_RESALE_SERVICES = ['DATA', 'CABLE', 'EDUCATION'] as const;

export type VtugateResaleService = (typeof VTUGATE_RESALE_SERVICES)[number];

/**
 * Catalog cost used for CrediNet markup.
 * `price` is what VTUGATE charges. `face_value` is a separate retail reference.
 */
export function readProviderCatalogPrice(source: Record<string, unknown>): {
  price: number | null;
  faceValue: number | null;
} {
  const price = pickNumber(source, ['price', 'amount', 'cost', 'value']);
  const faceValue = pickNumber(source, ['face_value', 'faceValue']);
  return { price, faceValue };
}

/**
 * Customer price from the provider `price`.
 * Markup > 0: price + price × markup%. Markup 0: the catalog `face_value`
 * (the base when no face value is known). Not capped at face value.
 */
export function quoteCustomerPrice(
  price: number,
  markupPercent: unknown,
  faceValue?: number | null,
): { markupAmount: number; customerPrice: number } {
  const base = roundMoney(price);
  const customerPrice =
    computeResaleCustomerPrice(base, markupPercent, faceValue) ?? base;
  return {
    customerPrice,
    markupAmount: roundMoney(customerPrice - base),
  };
}

export type ResalePurchaseQuote = {
  /** Provider/base price for the whole order. Sent as VTUGATE `amount`. */
  basePrice: number;
  faceValue: number | null;
  markupPercent: number;
  markupAmount: number;
  /** Final customer charge. Wallet debit and VTUGATE `resale_price`. */
  customerPrice: number;
};

/**
 * Order quote for data, cable, and education. Prices one unit first and
 * multiplies by quantity, so the total matches the per-unit catalog price
 * the customer saw (education pins are sold per unit).
 */
export function quoteResalePurchase(input: {
  price: number;
  faceValue?: number | null;
  markupPercent: unknown;
  quantity?: number | null;
}): ResalePurchaseQuote {
  const qty =
    input.quantity != null &&
    Number.isFinite(input.quantity) &&
    input.quantity > 0
      ? Math.floor(input.quantity)
      : 1;
  const unitFace =
    input.faceValue != null && Number.isFinite(input.faceValue)
      ? roundMoney(input.faceValue)
      : null;
  const unit = quoteCustomerPrice(input.price, input.markupPercent, unitFace);
  const basePrice = roundMoney(roundMoney(input.price) * qty);
  const customerPrice = roundMoney(unit.customerPrice * qty);
  return {
    basePrice,
    faceValue: unitFace == null ? null : roundMoney(unitFace * qty),
    markupPercent: parseMarkupPercent(input.markupPercent),
    markupAmount: roundMoney(customerPrice - basePrice),
    customerPrice,
  };
}

/** True when the amount the client sent matches the server quote (to the kobo). */
export function matchesQuotedPrice(
  requested: unknown,
  quote: Pick<ResalePurchaseQuote, 'customerPrice'>,
): boolean {
  const n = Number(requested);
  return (
    Number.isFinite(n) && Math.abs(roundMoney(n) - quote.customerPrice) < 0.005
  );
}

const PLAN_CODE_KEYS = [
  'code',
  'plan_code',
  'planId',
  'plan_id',
  'tarrifTypeId',
  'tariffTypeId',
  'product_code',
  'productCode',
  'id',
] as const;

/**
 * Raw (unmarked) catalog row for a plan code. Reads `data`, `plans`, or
 * `packages` arrays, or a bare array. Returns VTUGATE `price` and `face_value`.
 */
export function findCatalogPlan(
  catalog: unknown,
  planCode: string | number | null | undefined,
): { price: number; faceValue: number | null } | null {
  const wanted = planCode == null ? '' : String(planCode).trim();
  if (!wanted || catalog == null) {
    return null;
  }
  const lists: unknown[] = [];
  if (Array.isArray(catalog)) {
    lists.push(...catalog);
  } else if (typeof catalog === 'object') {
    const o = catalog as Record<string, unknown>;
    for (const key of ['data', 'plans', 'packages']) {
      if (Array.isArray(o[key])) {
        lists.push(...(o[key] as unknown[]));
      }
    }
  }
  for (const item of lists) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const row = item as Record<string, unknown>;
    const hit = PLAN_CODE_KEYS.some((key) => {
      const value = row[key];
      return (
        (typeof value === 'string' || typeof value === 'number') &&
        String(value).trim() === wanted
      );
    });
    if (!hit) {
      continue;
    }
    const { price, faceValue } = readProviderCatalogPrice(row);
    if (price == null || price <= 0) {
      return null;
    }
    return { price, faceValue };
  }
  return null;
}

/**
 * Actual VTUGATE commission from the buy/status payload.
 * Missing means unknown. Zero means the provider credited nothing.
 * Never substitutes `face_value - price`.
 */
export function readProviderCommission(
  source: Record<string, unknown> | null | undefined,
): number | null {
  if (!source) {
    return null;
  }
  const amount = pickNumber(source, ['commission_amount', 'commissionAmount']);
  if (amount == null) {
    return null;
  }
  return roundMoney(amount);
}

export function readChargedAmount(
  source: Record<string, unknown> | null | undefined,
): number | null {
  if (!source) {
    return null;
  }
  const amount = pickNumber(source, ['amount', 'charged_amount', 'chargedAmount']);
  if (amount == null || amount < 0) {
    return null;
  }
  return roundMoney(amount);
}

export type SaleEconomics = {
  price: number;
  faceValue: number | null;
  markupAmount: number;
  customerPrice: number;
  providerDebitAmount: number;
  providerCommission: number;
  credinetProfit: number;
};

/**
 * CrediNet profit is what the customer paid minus the net amount VTUGATE kept.
 * Provider commission is recorded beside that profit. When the response amount
 * is the gross face value and the commission is the face-value spread moved
 * into VTUGATE's commission balance, that spread is removed from the debit
 * once so it is not also treated as CrediNet markup.
 */
export function reconcileVtugateSale(input: {
  customerPrice: number;
  catalogPrice: number;
  faceValue?: number | null;
  chargedAmount?: number | null;
  commissionAmount?: number | null;
}): SaleEconomics {
  const price = roundMoney(input.catalogPrice);
  const customerPrice = roundMoney(input.customerPrice);
  const faceValue =
    input.faceValue == null || !Number.isFinite(input.faceValue)
      ? null
      : roundMoney(input.faceValue);
  const providerCommission =
    input.commissionAmount == null || !Number.isFinite(input.commissionAmount)
      ? 0
      : roundMoney(Math.max(0, input.commissionAmount));
  let providerDebitAmount =
    input.chargedAmount == null || !Number.isFinite(input.chargedAmount)
      ? price
      : roundMoney(input.chargedAmount);

  const spread =
    faceValue == null ? null : roundMoney(faceValue - price);
  const grossIsFaceValue =
    faceValue != null &&
    providerCommission > 0 &&
    spread != null &&
    Math.abs(providerDebitAmount - faceValue) <= 0.01 &&
    Math.abs(providerCommission - spread) <= 0.01;

  if (grossIsFaceValue) {
    providerDebitAmount = roundMoney(providerDebitAmount - providerCommission);
  }

  return {
    price,
    faceValue,
    markupAmount: roundMoney(customerPrice - price),
    customerPrice,
    providerDebitAmount,
    providerCommission,
    credinetProfit: roundMoney(customerPrice - providerDebitAmount),
  };
}

/**
 * Buy body amounts.
 * Data, cable, and education: `amount` is the provider/base price for the
 * order and `resale_price` is the final customer charge. VTUGATE has
 * confirmed `resale_price` may exceed `face_value`, so it is never capped.
 * Airtime and electricity have no `resale_price` field.
 */
export function vtugatePurchaseAmounts(
  serviceType: string,
  catalogPrice: number,
  customerPrice?: number | null,
): { amount: number; resale_price?: number } {
  const amount = roundMoney(catalogPrice);
  if (!(VTUGATE_RESALE_SERVICES as readonly string[]).includes(serviceType)) {
    return { amount };
  }
  const customer =
    customerPrice == null || !Number.isFinite(customerPrice)
      ? null
      : roundMoney(customerPrice);
  return customer != null && customer > 0
    ? { amount, resale_price: customer }
    : { amount };
}

/** First successful commission sticks. A later webhook must not add it again. */
export function mergeProviderCommission(
  existing: number | null | undefined,
  incoming: number | null | undefined,
): { amount: number | null; duplicate: boolean } {
  if (existing != null && Number.isFinite(existing)) {
    return { amount: roundMoney(existing), duplicate: true };
  }
  if (incoming == null || !Number.isFinite(incoming)) {
    return { amount: null, duplicate: false };
  }
  return { amount: roundMoney(incoming), duplicate: false };
}

/**
 * Profit snapshot from a data/cable/education row priced at checkout.
 * Null for other services and for rows without a stored base price.
 */
export function storedResaleSnapshot(tx: {
  type: string;
  amount: number;
  providerAmount?: number | null;
  markupPercent?: number | null;
}): ProfitSnapshot | null {
  if (!(VTUGATE_RESALE_SERVICES as readonly string[]).includes(tx.type)) {
    return null;
  }
  const base = Number(tx.providerAmount);
  if (tx.providerAmount == null || !Number.isFinite(base) || base <= 0) {
    return null;
  }
  const customerAmount = roundMoney(Number(tx.amount) || 0);
  const providerAmount = roundMoney(base);
  return {
    customerAmount,
    providerAmount,
    markupPercent: parseMarkupPercent(tx.markupPercent),
    profitAmount: roundMoney(customerAmount - providerAmount),
  };
}
