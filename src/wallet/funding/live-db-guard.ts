/**
 * Guard for scripts that WRITE to the LIVE database. PAYMENT_ENVIRONMENT
 * alone is not enough: the host in DATABASE_URL must also equal a LIVE
 * hostname the operator configured separately. Any doubt fails closed.
 */
export class LiveDatabaseGuardError extends Error {}

export type LiveDatabaseGuardInput = {
  paymentEnvironment?: string;
  databaseUrl?: string;
  /** From --live-db-host. */
  expectedHostFlag?: string;
  /** From LIVE_DATABASE_HOST. */
  expectedHostEnv?: string;
};

const clean = (v?: string) =>
  String(v ?? '')
    .trim()
    .toLowerCase();

export function databaseHostOf(databaseUrl: string): string {
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new LiveDatabaseGuardError('DATABASE_URL is not a valid URL.');
  }
  if (!/^postgres(ql)?:$/i.test(url.protocol)) {
    throw new LiveDatabaseGuardError(
      `DATABASE_URL must be a postgresql:// URL (got ${url.protocol}).`,
    );
  }
  // libpq and Prisma let ?host= override the host in the URL.
  if (url.searchParams.has('host')) {
    throw new LiveDatabaseGuardError(
      'DATABASE_URL overrides the host with ?host=. Refusing to guess which server it connects to.',
    );
  }
  const host = clean(url.hostname);
  if (!host) {
    throw new LiveDatabaseGuardError('DATABASE_URL has no hostname.');
  }
  return host;
}

/** Returns the verified LIVE hostname, or throws. */
export function assertLiveDatabase(input: LiveDatabaseGuardInput): string {
  const env = clean(input.paymentEnvironment);
  if (env !== 'production') {
    throw new LiveDatabaseGuardError(
      `PAYMENT_ENVIRONMENT is "${env || 'unset'}"; it must be "production".`,
    );
  }
  const flag = clean(input.expectedHostFlag);
  const fromEnv = clean(input.expectedHostEnv);
  if (!flag && !fromEnv) {
    throw new LiveDatabaseGuardError(
      'The LIVE database hostname is not configured. Pass --live-db-host <host> or set LIVE_DATABASE_HOST.',
    );
  }
  if (flag && fromEnv && flag !== fromEnv) {
    throw new LiveDatabaseGuardError(
      `--live-db-host (${flag}) and LIVE_DATABASE_HOST (${fromEnv}) disagree.`,
    );
  }
  const expected = flag || fromEnv;
  if (/[/:@?#\s]/.test(expected)) {
    throw new LiveDatabaseGuardError(
      'The LIVE database hostname must be a bare hostname, without scheme, port, user or path.',
    );
  }
  if (!input.databaseUrl) {
    throw new LiveDatabaseGuardError('DATABASE_URL is not set.');
  }
  const actual = databaseHostOf(input.databaseUrl);
  if (actual !== expected) {
    throw new LiveDatabaseGuardError(
      `DATABASE_URL points at "${actual}", not the LIVE database "${expected}".`,
    );
  }
  return actual;
}
