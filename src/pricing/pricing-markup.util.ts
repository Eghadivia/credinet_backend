/** Normalize catalog / UI provider names to the admin markup slug. */
export function normalizeProvider(p: string): string {
  return p.trim().toLowerCase().replace(/\s+/g, '_').replace(/_pin$/i, '');
}

const PROVIDER_ALIASES: Record<string, string> = {
  etisalat: '9mobile',
  globacom: 'glo',
  glo_ng: 'glo',
};

export function canonicalProvider(p: string): string {
  const n = normalizeProvider(p);
  return PROVIDER_ALIASES[n] ?? n;
}

/** Match `mtn` to `mtn_nigeria`, `dstv` to `dstv`, etc. */
export function providersMatch(a: string, b: string): boolean {
  const ca = canonicalProvider(a);
  const cb = canonicalProvider(b);
  if (!ca || !cb) {
    return false;
  }
  if (ca === cb) {
    return true;
  }
  const aHead = ca.split('_')[0];
  const bHead = cb.split('_')[0];
  if (aHead && aHead === bHead) {
    return true;
  }
  return ca.includes(cb) || cb.includes(ca);
}

export function parseMarkupPercent(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) {
    return 0;
  }
  return n;
}

/**
 * Customer-facing amount = provider/API base + admin markup %.
 * Markup 0 / missing returns the base (rounded to kobo).
 */
export function computeFinalPrice(
  basePrice: number | null | undefined,
  markupPercent: unknown,
): number | null {
  if (
    basePrice === null ||
    basePrice === undefined ||
    !Number.isFinite(basePrice)
  ) {
    return null;
  }
  const percent = parseMarkupPercent(markupPercent);
  if (percent <= 0) {
    return Math.round(basePrice * 100) / 100;
  }
  return Math.round(basePrice * (1 + percent / 100) * 100) / 100;
}

/**
 * Customer price for VTUGATE resale services (data, cable, education).
 * Markup > 0: base + base × markup%. Markup 0: the catalog `face_value`
 * (falls back to the base when the catalog has no face value).
 * Never capped at face value — VTUGATE accepts resale_price above it.
 */
export function computeResaleCustomerPrice(
  basePrice: number | null | undefined,
  markupPercent: unknown,
  faceValue?: number | null,
): number | null {
  if (parseMarkupPercent(markupPercent) > 0) {
    return computeFinalPrice(basePrice, markupPercent);
  }
  if (
    typeof faceValue === 'number' &&
    Number.isFinite(faceValue) &&
    faceValue > 0
  ) {
    return Math.round(faceValue * 100) / 100;
  }
  return computeFinalPrice(basePrice, 0);
}

/** Reverse a customer amount back to the provider/API base. */
export function toProviderAmount(
  customerAmount: number | null | undefined,
  markupPercent: unknown,
): number | null {
  if (
    customerAmount === null ||
    customerAmount === undefined ||
    !Number.isFinite(customerAmount)
  ) {
    return null;
  }
  const percent = parseMarkupPercent(markupPercent);
  if (percent <= 0) {
    return Math.round(customerAmount * 100) / 100;
  }
  return Math.round((customerAmount / (1 + percent / 100)) * 100) / 100;
}

function parsePlanAmount(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value.replace(/,/g, ''));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function withCustomerPriceOnItem(
  item: unknown,
  markupPercent: number,
  faceValueAtZeroMarkup: boolean,
): unknown {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    return item;
  }
  const row = item as Record<string, unknown>;
  // Markup base is VTUGATE `price` (then `amount`). `face_value` is not a price.
  const base = parsePlanAmount(row.price ?? row.amount);
  if (base === null) {
    return row;
  }
  const faceValue = parsePlanAmount(row.face_value ?? row.faceValue);
  const finalPrice =
    (faceValueAtZeroMarkup
      ? computeResaleCustomerPrice(base, markupPercent, faceValue)
      : computeFinalPrice(base, markupPercent)) ?? base;
  const next: Record<string, unknown> = {
    ...row,
    basePrice: base,
    finalPrice,
    ...(faceValue == null
      ? {}
      : { face_value: faceValue, faceValue }),
  };
  if (typeof row.price === 'string') {
    next.price = String(finalPrice);
  } else if (row.price != null) {
    next.price = finalPrice;
  } else if (row.amount != null) {
    next.amount =
      typeof row.amount === 'string' ? String(finalPrice) : finalPrice;
  }
  return next;
}

/**
 * Apply admin markup to catalog `price` fields. Keeps provider cost on `basePrice`.
 * With `faceValueAtZeroMarkup` (VTUGATE resale services), a 0% markup prices
 * the item at its `face_value`. Otherwise markup 0 leaves the price unchanged.
 */
export function withCustomerPrices(
  result: unknown,
  markupPercent: unknown,
  options?: { faceValueAtZeroMarkup?: boolean },
): unknown {
  const atFace = options?.faceValueAtZeroMarkup === true;
  const percent = parseMarkupPercent(markupPercent);
  if (result == null) {
    return result;
  }
  if (Array.isArray(result)) {
    return result.map((item) => withCustomerPriceOnItem(item, percent, atFace));
  }
  if (typeof result !== 'object') {
    return result;
  }
  const o = result as Record<string, unknown>;
  const next = { ...o };
  for (const key of ['data', 'plans', 'packages']) {
    if (Array.isArray(next[key])) {
      next[key] = (next[key] as unknown[]).map((item) =>
        withCustomerPriceOnItem(item, percent, atFace),
      );
    }
  }
  return next;
}
