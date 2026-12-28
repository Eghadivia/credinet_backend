/* eslint-disable @typescript-eslint/no-base-to-string */
function toRecordArray(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((x) => x && typeof x === 'object') as Record<
    string,
    unknown
  >[];
}

export function asRecordArray(data: unknown): Record<string, unknown>[] {
  if (Array.isArray(data)) {
    return toRecordArray(data);
  }
  if (data && typeof data === 'object') {
    const o = data as Record<string, unknown>;
    for (const key of [
      'data',
      'plans',
      'services',
      'items',
      'result',
      'data_plans',
      'cable_plans',
    ]) {
      const inner = o[key];
      if (Array.isArray(inner)) {
        return toRecordArray(inner);
      }
    }

    const nested = o.data;
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
      const nestedObj = nested as Record<string, unknown>;
      for (const key of [
        'data_plans',
        'cable_plans',
        'plans',
        'items',
        'services',
      ]) {
        const inner = nestedObj[key];
        if (Array.isArray(inner)) {
          return toRecordArray(inner);
        }
      }
    }
  }
  return [];
}

export function pickString(
  obj: Record<string, unknown>,
  keys: string[],
): string | null {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim()) {
      return v.trim();
    }
    if (typeof v === 'number') {
      return String(v);
    }
  }
  return null;
}

export function pickNumber(
  obj: Record<string, unknown>,
  keys: string[],
): number | null {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'number' && Number.isFinite(v)) {
      return v;
    }
    if (typeof v === 'string' && v.trim() !== '') {
      const n = Number(v.replace(/,/g, ''));
      if (Number.isFinite(n)) {
        return n;
      }
    }
  }
  return null;
}

export function normalizeProviderKey(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, '');
}

/** VTUGate expects Nigerian numbers as 11 digits with a leading 0 (e.g. 08012345678). */
export function normalizeNigerianPhoneForVtuGate(
  phone: string | null | undefined,
): string {
  if (!phone) {
    return '';
  }

  const digits = phone.replace(/\D/g, '');

  if (digits.startsWith('234') && digits.length >= 12) {
    return `0${digits.slice(3, 13)}`;
  }

  if (digits.length === 10) {
    return `0${digits}`;
  }

  if (digits.length === 11 && digits.startsWith('0')) {
    return digits;
  }

  return digits;
}

/** PaymentPoint / Payvessel require 0XXXXXXXXXX (11 digits). */
export function nigerianPhoneForVirtualAccount(
  phone: string | null | undefined,
): string | null {
  const normalized = normalizeNigerianPhoneForVtuGate(phone);
  if (/^0[7-9]\d{9}$/.test(normalized)) {
    return normalized;
  }
  return null;
}

export const NETWORK_ALIASES: Record<string, string[]> = {
  mtn: ['mtn'],
  airtel: ['airtel'],
  glo: ['glo', 'globacom'],
  '9mobile': ['9mobile', 'etisalat', '9mob'],
  etisalat: ['9mobile', 'etisalat', '9mob'],
  dstv: ['dstv', 'dstvnigeria'],
  gotv: ['gotv', 'gotvnigeria'],
  startimes: ['startimes', 'startime', 'startimesnigeria'],
};

export function providerKeysMatch(
  requested: string,
  candidate: string,
): boolean {
  const req = normalizeProviderKey(requested);
  const cand = normalizeProviderKey(candidate);
  if (!req || !cand) {
    return false;
  }
  if (req === cand) {
    return true;
  }
  if (cand.includes(req) || req.includes(cand)) {
    return true;
  }

  const reqAliases = NETWORK_ALIASES[req] ?? [req];
  const candAliases = NETWORK_ALIASES[cand] ?? [cand];

  if (reqAliases.some((a) => candAliases.includes(a))) {
    return true;
  }

  return reqAliases.some(
    (alias) =>
      cand.includes(normalizeProviderKey(alias)) ||
      candAliases.some((b) => b.includes(req) || req.includes(b)),
  );
}

export function pickNetworkName(
  service: Record<string, unknown>,
): string | null {
  return pickString(service, [
    'network_name',
    'network',
    'networkName',
    'cable_name',
    'tv_name',
    'bouquet_name',
    'service_name',
    'name',
    'label',
    'disco',
    'slug',
    'code',
    'type',
  ]);
}

export function formatDataTypeLabel(dataType: string): string {
  const key = dataType.trim().toLowerCase();
  const labels: Record<string, string> = {
    sme: 'SME',
    dg: 'DG',
    cg: 'CG',
    data_share: 'DATA_SHARE',
    awoof: 'Awoof',
    broadband: 'Broadband',
    gifting: 'Gifting',
    mega: 'Mega',
  };
  if (labels[key]) {
    return labels[key];
  }
  return key
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function describeVtuGateService(
  service: Record<string, unknown>,
): string {
  const id = pickString(service, ['service_id', 'id', 'code']);
  const label = pickNetworkName(service);
  const provider = pickString(service, ['provider']);
  return `{ id: ${id ?? '?'}, label: ${label ?? '?'}, upstream: ${provider ?? '?'} }`;
}

/** VTUGate often returns a single object in `data`, not an array. */
export function extractVtuGateRecord(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') {
    return {};
  }
  const root = raw as Record<string, unknown>;
  const data = root.data;

  if (data && typeof data === 'object' && !Array.isArray(data)) {
    return data as Record<string, unknown>;
  }

  const rows = asRecordArray(raw);
  if (rows.length) {
    return rows[0];
  }

  return root;
}

const FAIL_STATUS_WORDS = new Set([
  'failed',
  'fail',
  'rejected',
  'unsuccessful',
  'declined',
  'reversed',
]);

const DELIVERED_STATUS_WORDS = new Set([
  'success',
  'successful',
  'completed',
  'delivered',
  'true',
]);

function nestedPurchaseRecord(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') {
    return {};
  }
  const o = raw as Record<string, unknown>;
  if (o.data && typeof o.data === 'object' && !Array.isArray(o.data)) {
    return o.data as Record<string, unknown>;
  }
  return o;
}

function statusToken(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase();
}

/** Status lookup rejected or missed the row. That is not a failed purchase. */
export function isVtuGateStatusLookupError(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') {
    return false;
  }
  const o = raw as Record<string, unknown>;
  const data = nestedPurchaseRecord(raw);
  const message = `${pickString(data, ['provider_message', 'message', 'description']) || ''} ${pickString(o, ['message', 'description', 'error']) || ''}`.toLowerCase();
  return (
    /transaction_id or external_reference/.test(message) ||
    /\b(not found|no transaction|unknown request|does not exist)\b/.test(
      message,
    )
  );
}

/**
 * True when VTUGate/downstream confirmed the *purchase* failed.
 * Envelope `{ status: false }` alone is not enough — that is also returned
 * when transactionstatus cannot find our reference.
 */
export function isVtuGatePurchaseFailure(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || isVtuGateStatusLookupError(raw)) {
    return false;
  }
  const o = raw as Record<string, unknown>;
  const data = nestedPurchaseRecord(raw);
  const message = `${pickString(data, ['provider_message', 'message', 'description']) || ''} ${pickString(o, ['message', 'description', 'error']) || ''}`.toLowerCase();

  const providerStatus = data.provider_status ?? o.provider_status;
  if (providerStatus === false || providerStatus === 'false') {
    return true;
  }

  const nestedTokens = [
    data.status,
    data.transaction_status,
    data.txn_status,
    data.provider_status,
  ].map(statusToken);

  if (nestedTokens.some((t) => FAIL_STATUS_WORDS.has(t))) {
    return true;
  }

  if (
    /\b(failed|rejected|unsuccessful|declined)\b/.test(message) &&
    !/\bpending|processing\b/.test(message)
  ) {
    return true;
  }
  return false;
}

export type VtuGateVerdict = 'success' | 'failed' | 'pending';

/**
 * VTUGate's own status is the status CrediNet shows.
 * `{ status: true }` / "Transaction successful" is SUCCESS immediately.
 * An explicit failure is FAILED. A still-processing reply stays pending.
 * A status-lookup error is not a purchase result.
 */
export function classifyVtuGateOutcome(raw: unknown): VtuGateVerdict {
  if (!raw || typeof raw !== 'object') {
    return 'pending';
  }
  if (isVtuGateStatusLookupError(raw)) {
    return 'pending';
  }
  if (isVtuGatePurchaseFailure(raw)) {
    return 'failed';
  }
  if (isVtuGateRetry(raw) && !isVtuGatePurchaseDelivered(raw)) {
    return 'pending';
  }
  if (isVtuGatePurchaseDelivered(raw) || isVtuGateSuccess(raw)) {
    return 'success';
  }
  return 'pending';
}

export function providerStatusLabel(raw: unknown): string {
  if (!raw || typeof raw !== 'object') {
    return 'unknown';
  }
  const root = raw as Record<string, unknown>;
  const data = nestedPurchaseRecord(raw);
  const status = data.transaction_status ?? data.txn_status ?? data.status ?? root.status;
  const message =
    pickString(data, ['provider_message', 'message', 'description']) ??
    pickString(root, ['message', 'description', 'error']);
  return [status, message].filter((part) => part != null && part !== '').join(' ').slice(0, 240);
}

export function providerTransactionId(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const root = raw as Record<string, unknown>;
  const data = nestedPurchaseRecord(raw);
  return (
    pickString(data, ['transaction_id', 'transactionId', 'trans_id']) ??
    pickString(root, ['transaction_id', 'transactionId', 'trans_id'])
  );
}

/** Downstream actually delivered — not merely "request accepted". */
export function isVtuGatePurchaseDelivered(raw: unknown): boolean {
  if (isVtuGatePurchaseFailure(raw)) {
    return false;
  }
  const o = (raw ?? {}) as Record<string, unknown>;
  const data = nestedPurchaseRecord(raw);
  const providerStatus = data.provider_status ?? o.provider_status;
  if (providerStatus === true || providerStatus === 'true') {
    return true;
  }
  const nested = statusToken(
    data.transaction_status ?? data.txn_status ?? data.status,
  );
  if (DELIVERED_STATUS_WORDS.has(nested) && nested !== 'true') {
    return true;
  }
  return false;
}

export function isVtuGateSuccess(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') {
    return false;
  }
  const o = raw as Record<string, unknown>;
  const status = o.status;

  if (status === false || status === 'false') {
    return false;
  }

  const data = o.data;
  if (data && typeof data === 'object') {
    const providerStatus = (data as Record<string, unknown>).provider_status;
    if (providerStatus === false || providerStatus === 'false') {
      return false;
    }
    if (providerStatus === true || providerStatus === 'true') {
      return status === true || status === 'true' || status === 'success';
    }
  }

  if (status === true || status === 'true' || status === 'success') {
    return true;
  }
  if (status === 200 || status === '200' || status === '2000') {
    return true;
  }
  const code = o.code ?? o.response_code;
  if (code === 200 || code === '200' || code === '2000') {
    return true;
  }
  return false;
}

export function isVtuGateRetry(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || isVtuGatePurchaseFailure(raw)) {
    return false;
  }
  const o = raw as Record<string, unknown>;
  const data = nestedPurchaseRecord(raw);
  const tokens = [
    o.status,
    data.status,
    data.transaction_status,
    data.txn_status,
  ].map(statusToken);
  return (
    tokens.includes('3000') ||
    tokens.includes('pending') ||
    tokens.includes('processing') ||
    tokens.includes('initiated')
  );
}

export function toTopupboxPurchaseStatus(raw: unknown): {
  status: string;
  message?: string;
  data?: unknown;
} {
  console.log('[PURCHASE_STATUS] mapping raw provider response', {
    raw,
    isFailure: isVtuGatePurchaseFailure(raw),
    isDelivered: isVtuGatePurchaseDelivered(raw),
    isSuccess: isVtuGateSuccess(raw),
    isRetry: isVtuGateRetry(raw),
  });

  if (isVtuGateStatusLookupError(raw)) {
    const o = (raw ?? {}) as Record<string, unknown>;
    const mapped = {
      status: '3000',
      message:
        pickString(o, ['message', 'description', 'error', 'msg']) ??
        'Purchase status could not be confirmed yet',
      data: o.data,
      _raw: raw,
    };
    console.log(
      '[PURCHASE_STATUS] → RETRY (status lookup, not a purchase failure)',
      mapped,
    );
    return mapped;
  }

  if (isVtuGatePurchaseFailure(raw)) {
    const o = (raw ?? {}) as Record<string, unknown>;
    const nested =
      o.data && typeof o.data === 'object'
        ? (o.data as Record<string, unknown>)
        : null;
    const mapped = {
      status: 'FAILED',
      message:
        pickString(nested ?? {}, [
          'provider_message',
          'description',
          'message',
        ]) ??
        pickString(o, ['message', 'description', 'error', 'msg']) ??
        'Provider purchase failed',
      data: o.data,
      _raw: raw,
    };
    console.log('[PURCHASE_STATUS] → FAILED (explicit provider failure)', mapped);
    return mapped;
  }

  if (isVtuGateSuccess(raw)) {
    const mapped = {
      status: '2000',
      message:
        pickString((raw as Record<string, unknown>) ?? {}, [
          'message',
          'description',
          'msg',
        ]) ?? undefined,
      data: (raw as Record<string, unknown>).data,
      _raw: raw,
    };
    console.log('[PURCHASE_STATUS] → SUCCESS (200)', mapped);
    return mapped;
  }
  if (isVtuGateRetry(raw)) {
    const mapped = {
      status: '3000',
      message:
        pickString((raw as Record<string, unknown>) ?? {}, [
          'message',
          'description',
        ]) ?? undefined,
      data: (raw as Record<string, unknown>).data,
      _raw: raw,
    };
    console.log('[PURCHASE_STATUS] → RETRY (3000)', mapped);
    return mapped;
  }
  const o = (raw ?? {}) as Record<string, unknown>;
  const nested =
    o.data && typeof o.data === 'object'
      ? (o.data as Record<string, unknown>)
      : null;
  const message =
    pickString(nested ?? {}, ['provider_message', 'description', 'message']) ??
    pickString(o, ['message', 'description', 'error', 'msg']) ??
    'Request failed';

  const mapped = {
    status: 'FAILED',
    message,
    data: o.data,
  };
  console.log('[PURCHASE_STATUS] → FAILED (will likely refund)', {
    mapped,
    rawStatus: o.status,
    rawCode: o.code ?? o.response_code,
    providerStatus: nested?.provider_status,
  });
  return mapped;
}

export function getPurchaseStatus(result: unknown): string | undefined {
  if (!result || typeof result !== 'object') {
    return undefined;
  }
  const status = (result as Record<string, unknown>).status;
  return status === undefined || status === null ? undefined : String(status);
}

const ELECTRICITY_UNIT_KEY =
  /^(units?|kwh|purchasedunits|electricityunits|tokenunits|creditunits|noofunits|unitspurchased|unitpurchased|amountofunits|amountofpower|standardunits|stdunits|discounits|meterunits|energyunits|unitvalue)$/;

function normalizeKey(key: string): string {
  return key.replace(/[^a-z0-9]/gi, '').toLowerCase();
}

function looksLikeMeterToken(value: string): boolean {
  return value.replace(/\D/g, '').length >= 16;
}

function unitsFromFreeText(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed || looksLikeMeterToken(trimmed)) {
    return null;
  }

  const patterns = [
    /(?:^|[^a-z])(?:units?|kwh|energy)\s*[:=]?\s*([\d]+(?:\.\d+)?)/i,
    /([\d]+(?:\.\d+)?)\s*(?:k\s*w?h|units?)\b/i,
    /<\s*units?\s*>\s*([\d]+(?:\.\d+)?)\s*<\s*\/\s*units?\s*>/i,
  ];

  for (const pattern of patterns) {
    const match = trimmed.match(pattern);
    if (match?.[1]) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n > 0 && n < 1_000_000) {
        return /kwh/i.test(trimmed) ? `${n} kWh` : String(n);
      }
    }
  }
  return null;
}

function normalizeUnitValue(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return String(value);
  }
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed || looksLikeMeterToken(trimmed)) {
    return null;
  }
  const fromText = unitsFromFreeText(trimmed);
  if (fromText) {
    return fromText;
  }
  const n = Number(trimmed.replace(/,/g, '').replace(/[^\d.]/g, ''));
  if (Number.isFinite(n) && n > 0 && n < 1_000_000) {
    return String(n);
  }
  return null;
}

function walkElectricityUnits(node: unknown, depth = 0): string | null {
  if (node === null || depth > 8) {
    return null;
  }

  if (typeof node === 'string') {
    const trimmed = node.trim();
    if (
      (trimmed.startsWith('{') || trimmed.startsWith('[')) &&
      trimmed.length < 50_000
    ) {
      try {
        return walkElectricityUnits(JSON.parse(trimmed), depth + 1);
      } catch {
        /* not JSON */
      }
    }
    return unitsFromFreeText(trimmed);
  }

  if (typeof node === 'number') {
    return null;
  }

  if (Array.isArray(node)) {
    for (const item of node) {
      const found = walkElectricityUnits(item, depth + 1);
      if (found) {
        return found;
      }
    }
    return null;
  }

  if (typeof node !== 'object') {
    return null;
  }

  const rec = node as Record<string, unknown>;
  const pairName = rec.name ?? rec.key ?? rec.field ?? rec.label;
  const pairValue = rec.value ?? rec.val ?? rec.data;
  if (pairName !== null && pairValue !== null) {
    const nameKey = normalizeKey(String(pairName));
    if (
      ELECTRICITY_UNIT_KEY.test(nameKey) ||
      (nameKey.includes('unit') &&
        !nameKey.includes('token') &&
        !nameKey.includes('amount') &&
        !nameKey.includes('price') &&
        !nameKey.includes('quantity'))
    ) {
      const fromPair = normalizeUnitValue(pairValue);
      if (fromPair) {
        return fromPair;
      }
    }
  }

  for (const [key, value] of Object.entries(rec)) {
    const nk = normalizeKey(key);
    const keyLooksLikeUnits =
      ELECTRICITY_UNIT_KEY.test(nk) ||
      (nk.includes('unit') &&
        !nk.includes('token') &&
        !nk.includes('amount') &&
        !nk.includes('price') &&
        !nk.includes('quantity'));
    if (keyLooksLikeUnits) {
      const found = normalizeUnitValue(value);
      if (found) {
        return found;
      }
    }
  }

  for (const value of Object.values(rec)) {
    if (value && typeof value === 'object') {
      const found = walkElectricityUnits(value, depth + 1);
      if (found) {
        return found;
      }
    } else if (typeof value === 'string') {
      const found = walkElectricityUnits(value, depth + 1);
      if (found) {
        return found;
      }
    }
  }

  return null;
}

const TOKEN_KEY =
  /^(token|stdtoken|maintoken|purchasedcode|metertoken|electricitytoken|prepaidtoken|credittoken|tokencode|pincode|pin)$/;

function isExplicitTokenValue(text: string): boolean {
  const cleaned = text.replace(/^token\s*[:=]\s*/i, '').trim();
  if (!cleaned) return false;
  if (/^(true|false|null|undefined|none|n\/a|pending|success|failed)$/i.test(cleaned)) {
    return false;
  }
  const digits = cleaned.replace(/\D/g, '');
  if (digits.length >= 8) return true;
  return cleaned.length >= 8 && /[0-9]/.test(cleaned);
}

export function extractElectricityToken(result: unknown): string | null {
  const walk = (node: unknown, depth = 0): string | null => {
    if (node === null || depth > 8) {
      return null;
    }
    if (typeof node === 'string') {
      const trimmed = node.trim();
      if (
        (trimmed.startsWith('{') || trimmed.startsWith('[')) &&
        trimmed.length < 50_000
      ) {
        try {
          return walk(JSON.parse(trimmed), depth + 1);
        } catch {
          /* not JSON */
        }
      }
      const tokenMatch = trimmed.match(
        /(?:token|pin)\s*[:=]?\s*([0-9][0-9\s-]{14,})/i,
      );
      if (tokenMatch?.[1] && looksLikeMeterToken(tokenMatch[1])) {
        return tokenMatch[1].replace(/\s+/g, ' ').trim();
      }
      return null;
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        const found = walk(item, depth + 1);
        if (found) {
          return found;
        }
      }
      return null;
    }
    if (typeof node !== 'object') {
      return null;
    }
    const rec = node as Record<string, unknown>;
    for (const [key, value] of Object.entries(rec)) {
      if (TOKEN_KEY.test(normalizeKey(key))) {
        const text = String(value ?? '').trim();
        if (isExplicitTokenValue(text)) {
          return text.replace(/^token\s*[:=]\s*/i, '').trim();
        }
      }
    }
    for (const value of Object.values(rec)) {
      if (value && (typeof value === 'object' || typeof value === 'string')) {
        const found = walk(value, depth + 1);
        if (found) {
          return found;
        }
      }
    }
    return null;
  };

  if (!result || typeof result !== 'object') {
    return null;
  }
  const root = result as Record<string, unknown>;
  return walk(root._raw) ?? walk(result);
}

export type ElectricitySettlement = {
  units: string | null;
  token: string | null;
  paymentUsedFor: string | null;
  isDebtPayment: boolean;
  debtBefore: number | null;
  debtRemaining: number | null;
  customerName: string | null;
  customerAddress: string | null;
  message: string | null;
};

/** Normalize electricity buy / requery payload for DB + UI.
 * VTUGate `debt_before` is remaining AFTER this payment (debt_remaining is often always 0).
 * We store:
 *   debtRemaining = provider debt_before
 *   debtBefore    = amountPaid + provider debt_before
 */
export function extractElectricitySettlement(
  result: unknown,
  amountPaid?: number,
): ElectricitySettlement {
  const root =
    result && typeof result === 'object'
      ? (result as Record<string, unknown>)
      : {};
  const raw =
    root._raw && typeof root._raw === 'object'
      ? (root._raw as Record<string, unknown>)
      : root;
  const data =
    raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)
      ? (raw.data as Record<string, unknown>)
      : root.data && typeof root.data === 'object' && !Array.isArray(root.data)
        ? (root.data as Record<string, unknown>)
        : {};

  const paymentUsedFor =
    String(data.payment_used_for ?? root.paymentUsedFor ?? '')
      .trim()
      .toLowerCase() || null;
  const message =
    pickString(root, ['message', 'description']) ??
    pickString(raw, ['message', 'description']) ??
    pickString(data, ['provider_message', 'message', 'description']);
  const isDebtPayment =
    paymentUsedFor === 'debt' ||
    /applied to outstanding debt|no token issued/i.test(String(message || ''));

  const providerBalanceRaw = Number(data.debt_before ?? root.debtBefore);
  const providerBalance = Number.isFinite(providerBalanceRaw)
    ? providerBalanceRaw
    : null;

  const paidRaw = Number(
    amountPaid ?? root.amount ?? data.amount ?? data.token_amount,
  );
  const paid = Number.isFinite(paidRaw) && paidRaw > 0 ? paidRaw : null;

  let debtRemaining: number | null = null;
  let debtBefore: number | null = null;

  if (isDebtPayment && providerBalance !== null) {
    // Provider debt_before = remaining after payment; ignore debt_remaining: 0
    debtRemaining = Math.max(0, Number(providerBalance.toFixed(4)));
    debtBefore =
      paid !== null ? Number((paid + debtRemaining).toFixed(4)) : debtRemaining;
  } else {
    debtBefore = providerBalance;
    const debtRemainingRaw = Number(data.debt_remaining ?? root.debtRemaining);
    debtRemaining = Number.isFinite(debtRemainingRaw) ? debtRemainingRaw : null;
  }

  const unitsRaw = extractElectricityUnits(result);
  const tokenRaw = extractElectricityToken(result);
  const units =
    unitsRaw && !/^TOKEN\b/i.test(unitsRaw) && !/^DEBT\b/i.test(unitsRaw)
      ? unitsRaw
      : typeof root.units === 'string' &&
          root.units.trim() &&
          !/^TOKEN\b/i.test(root.units) &&
          !/^DEBT\b/i.test(root.units)
        ? root.units.trim()
        : null;

  return {
    units: isDebtPayment ? null : units,
    token: isDebtPayment
      ? null
      : tokenRaw ||
        (typeof root.electricityToken === 'string' &&
        root.electricityToken.trim()
          ? root.electricityToken.trim()
          : typeof root.token === 'string' && root.token.trim()
            ? root.token.trim()
            : null),
    paymentUsedFor: isDebtPayment ? 'debt' : paymentUsedFor,
    isDebtPayment,
    debtBefore,
    debtRemaining,
    customerName:
      pickString(data, ['customer_name', 'customerName', 'name']) ??
      pickString(root, ['meterCustomerName', 'customer_name']),
    customerAddress:
      pickString(data, [
        'customer_address',
        'customerAddress',
        'service_address',
        'serviceAddress',
        'address',
        'cust_address',
      ]) ?? pickString(root, ['serviceAddress', 'customer_address']),
    message,
  };
}

export type DebtDisplayFields = {
  debtBefore: number | null;
  debtRemaining: number | null;
  paymentUsedFor: string | null;
  isDebtPayment: boolean;
};

/**
 * Normalize debt fields for API / receipts.
 * New rows: debtRemaining = provider balance after pay, debtBefore = paid + remaining.
 * Legacy rows may have provider balance stored as debtBefore with remaining 0,
 * or only `DEBT|remaining|before` in units.
 */
export function resolveDebtDisplayFields(tx: {
  amount?: unknown;
  units?: unknown;
  paymentUsedFor?: unknown;
  debtBefore?: unknown;
  debtRemaining?: unknown;
}): DebtDisplayFields {
  const paymentUsedForRaw = String(tx.paymentUsedFor || '')
    .trim()
    .toLowerCase();
  const unitsRaw = String(tx.units || '').trim();
  const debtFromUnits = unitsRaw.match(/^DEBT\|([^|]*)\|([^|]*)$/i);
  const paidAmount = Number(tx.amount ?? 0);

  let debtRemaining: number | null =
    tx.debtRemaining !== null && Number.isFinite(Number(tx.debtRemaining))
      ? Number(tx.debtRemaining)
      : debtFromUnits?.[1] !== '' && debtFromUnits?.[1] != null
        ? Number(debtFromUnits[1])
        : null;
  if (debtRemaining !== null && !Number.isFinite(debtRemaining)) {
    debtRemaining = null;
  }

  let debtBefore: number | null =
    tx.debtBefore !== null && Number.isFinite(Number(tx.debtBefore))
      ? Number(tx.debtBefore)
      : debtFromUnits?.[2] !== '' &&
          debtFromUnits?.[2] != null &&
          Number.isFinite(Number(debtFromUnits[2]))
        ? Number(debtFromUnits[2])
        : null;
  if (debtBefore !== null && !Number.isFinite(debtBefore)) {
    debtBefore = null;
  }

  const looksLikeDebt =
    paymentUsedForRaw === 'debt' ||
    Boolean(debtFromUnits) ||
    (/outstanding debt|no token issued/i.test(unitsRaw) &&
      (debtBefore !== null || debtRemaining !== null));

  if (looksLikeDebt) {
    // Old rows: provider balance stored as debtBefore with remaining 0
    if (
      debtBefore !== null &&
      paidAmount > 0 &&
      (debtRemaining === null || debtRemaining === 0) &&
      debtBefore > paidAmount
    ) {
      debtRemaining = debtBefore;
      debtBefore = Number((paidAmount + debtRemaining).toFixed(2));
    } else if (
      debtRemaining !== null &&
      (debtBefore === null || !Number.isFinite(debtBefore)) &&
      paidAmount > 0
    ) {
      debtBefore = Number((paidAmount + debtRemaining).toFixed(2));
    }
  }

  return {
    debtBefore,
    debtRemaining,
    paymentUsedFor: looksLikeDebt ? 'debt' : paymentUsedForRaw || null,
    isDebtPayment: looksLikeDebt,
  };
}

/** Pull purchased kWh / units from TopupBox or VTUGate buy-electricity responses. */
export function extractElectricityUnits(result: unknown): string | null {
  if (!result || typeof result !== 'object') {
    return null;
  }

  const root = result as Record<string, unknown>;
  const fromRaw = walkElectricityUnits(root._raw);
  if (fromRaw) {
    return fromRaw;
  }
  const walked = walkElectricityUnits(result);
  if (walked) {
    return walked;
  }
  try {
    return unitsFromFreeText(JSON.stringify(result));
  } catch {
    return null;
  }
}

/** TopupBox returns HTTP 200 even when purchase fails (e.g. status 5010, 417). */
export function isTopupBoxSuccess(data: unknown): boolean {
  if (!data || typeof data !== 'object') {
    return false;
  }
  const status = (data as Record<string, unknown>).status;
  if (status === undefined || status === null) {
    return true;
  }
  return String(status) === '2000';
}

export function toTopupboxCatalogResponse(
  items: unknown[],
  description = 'Success',
): { status: string; description: string; data: unknown[] } {
  return {
    status: '200',
    description,
    data: items,
  };
}
