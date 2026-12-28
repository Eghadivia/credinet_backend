/**
 * Redacts a provider payload before it is stored for audit. Keeps references,
 * amounts, dates and statuses; masks personal data and secrets.
 */
const SECRET_KEY =
  /bvn|nin|phone|mobile|email|first_?name|last_?name|middle_?name|full_?name|acct_?name|account_?name|customer_?name|address|dob|birth|signature|secret|token|password|api_?key|authorization/i;

function maskValue(value: unknown): string {
  const text =
    typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  if (text.length <= 4) {
    return '***';
  }
  return `***${text.slice(-2)}`;
}

export function redactPayload(value: unknown, depth = 0): unknown {
  if (depth > 6) {
    return '[depth limit]';
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((v) => redactPayload(v, depth + 1));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      out[key] =
        SECRET_KEY.test(key) &&
        v !== null &&
        v !== undefined &&
        typeof v !== 'object'
          ? maskValue(v)
          : redactPayload(v, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string' && value.length > 500) {
    return `${value.slice(0, 500)}…`;
  }
  return value;
}
