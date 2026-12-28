import {
  assertLiveDatabase,
  databaseHostOf,
  LiveDatabaseGuardError,
} from './live-db-guard';

const LIVE_HOST = 'credinet-db.example.af-south-1.rds.amazonaws.com';
const LIVE_URL = `postgresql://user:secret@${LIVE_HOST}:5432/credinet_db?sslmode=verify-full`;
const DEV_URL = 'postgresql://user:secret@192.168.11.100:5432/credinet_db';

const ok = {
  paymentEnvironment: 'production',
  databaseUrl: LIVE_URL,
  expectedHostFlag: LIVE_HOST,
};

describe('LIVE write guard (assertLiveDatabase)', () => {
  it('passes only for production + matching LIVE host', () => {
    expect(assertLiveDatabase(ok)).toBe(LIVE_HOST);
    expect(
      assertLiveDatabase({
        paymentEnvironment: 'production',
        databaseUrl: LIVE_URL,
        expectedHostEnv: LIVE_HOST.toUpperCase(),
      }),
    ).toBe(LIVE_HOST);
  });

  it('refuses when PAYMENT_ENVIRONMENT is not production', () => {
    for (const env of [undefined, '', 'development', 'prod']) {
      expect(() =>
        assertLiveDatabase({ ...ok, paymentEnvironment: env }),
      ).toThrow(LiveDatabaseGuardError);
    }
  });

  it('fails closed when the LIVE hostname is not configured', () => {
    expect(() =>
      assertLiveDatabase({ ...ok, expectedHostFlag: undefined }),
    ).toThrow(/not configured/);
    expect(() =>
      assertLiveDatabase({ ...ok, expectedHostFlag: '   ' }),
    ).toThrow(/not configured/);
  });

  it('refuses a DEV database even with PAYMENT_ENVIRONMENT=production', () => {
    expect(() => assertLiveDatabase({ ...ok, databaseUrl: DEV_URL })).toThrow(
      /points at "192\.168\.11\.100"/,
    );
  });

  it('refuses look-alike hosts (no partial or suffix match)', () => {
    for (const host of [
      `${LIVE_HOST}.evil.com`,
      `dev-${LIVE_HOST}`,
      'credinet-db',
    ]) {
      expect(() =>
        assertLiveDatabase({
          ...ok,
          databaseUrl: `postgresql://u:p@${host}:5432/credinet_db`,
        }),
      ).toThrow(LiveDatabaseGuardError);
    }
  });

  it('refuses when flag and LIVE_DATABASE_HOST disagree', () => {
    expect(() =>
      assertLiveDatabase({ ...ok, expectedHostEnv: '192.168.11.100' }),
    ).toThrow(/disagree/);
  });

  it('refuses an expected host that is a URL, not a bare hostname', () => {
    expect(() =>
      assertLiveDatabase({ ...ok, expectedHostFlag: `${LIVE_HOST}:5432` }),
    ).toThrow(/bare hostname/);
    expect(() =>
      assertLiveDatabase({ ...ok, expectedHostFlag: LIVE_URL }),
    ).toThrow(LiveDatabaseGuardError);
  });

  it('refuses missing, invalid or non-postgres DATABASE_URL', () => {
    for (const databaseUrl of [
      undefined,
      '',
      'not a url',
      `mysql://u:p@${LIVE_HOST}/db`,
    ]) {
      expect(() => assertLiveDatabase({ ...ok, databaseUrl })).toThrow(
        LiveDatabaseGuardError,
      );
    }
  });

  it('refuses a ?host= override that would connect somewhere else', () => {
    expect(() =>
      assertLiveDatabase({
        ...ok,
        databaseUrl: `${LIVE_URL}&host=192.168.11.100`,
      }),
    ).toThrow(/overrides the host/);
  });

  it('reads the hostname from postgres URLs', () => {
    expect(databaseHostOf(LIVE_URL)).toBe(LIVE_HOST);
    expect(databaseHostOf('postgres://u@Localhost/db')).toBe('localhost');
  });
});
