import * as crypto from 'crypto';
import { PaymentEnvironment } from '@prisma/client';

/**
 * Which payment environment this server is, and whether it may move money.
 *
 * Funding is only enabled when:
 * - PAYMENT_ENVIRONMENT is set explicitly (never derived from NODE_ENV), and
 * - the VTUGate merchant behind VTUGATE_API_KEY matches that environment.
 *
 * VTUGATE_PRODUCTION_MERCHANT_EMAIL is the email of the LIVE VTUGate merchant.
 * Set it in BOTH environments:
 * - production: the connected merchant must be this account.
 * - development: the connected merchant must NOT be this account.
 */
export type FundingEnvironmentName = 'development' | 'production';

export type FundingEnvironmentConfig = {
  environment: FundingEnvironmentName | null;
  productionMerchantEmail: string;
  apiKey: string;
  reconcileEnabled: boolean;
  webhookAutoRegister: boolean;
};

export type MerchantIdentity = {
  email: string;
  businessName: string;
};

export type FundingEnvironmentState = {
  environment: FundingEnvironmentName | null;
  prismaEnvironment: PaymentEnvironment | null;
  refPrefix: string;
  foreignRefPrefix: string;
  enabled: boolean;
  reconcileEnabled: boolean;
  webhookAutoRegister: boolean;
  problems: string[];
  merchant: MerchantIdentity | null;
  keyFingerprint: string;
};

export const REF_PREFIX: Record<FundingEnvironmentName, string> = {
  production: 'live_',
  development: 'dev_',
};

type ConfigReader = { get<T = string>(key: string): T | undefined };

function flag(value: unknown, fallback: boolean): boolean {
  const text = (typeof value === 'string' ? value : '').trim().toLowerCase();
  if (!text) {
    return fallback;
  }
  return text === 'true' || text === '1' || text === 'yes';
}

export function readFundingConfig(
  config: ConfigReader,
): FundingEnvironmentConfig {
  const raw = String(config.get('PAYMENT_ENVIRONMENT') || '')
    .trim()
    .toLowerCase();
  const environment: FundingEnvironmentName | null =
    raw === 'production' || raw === 'development' ? raw : null;
  return {
    environment,
    productionMerchantEmail: String(
      config.get('VTUGATE_PRODUCTION_MERCHANT_EMAIL') || '',
    )
      .trim()
      .toLowerCase(),
    apiKey: String(config.get('VTUGATE_API_KEY') || ''),
    // Production reconciles by default; development must opt in.
    reconcileEnabled: flag(
      config.get('WALLET_FUNDING_RECONCILE_ENABLED'),
      environment === 'production',
    ),
    // Never re-point the shared webhook unless asked to.
    webhookAutoRegister: flag(
      config.get('VTUGATE_WEBHOOK_AUTO_REGISTER'),
      false,
    ),
  };
}

/** Safe to log: first 12 hex chars of sha256(apiKey). */
export function keyFingerprint(apiKey: string): string {
  if (!apiKey) {
    return 'none';
  }
  return crypto.createHash('sha256').update(apiKey).digest('hex').slice(0, 12);
}

export function evaluateFundingEnvironment(
  cfg: FundingEnvironmentConfig,
  merchant: MerchantIdentity | null,
  merchantError?: string,
): FundingEnvironmentState {
  const problems: string[] = [];
  const env = cfg.environment;

  if (!env) {
    problems.push(
      'PAYMENT_ENVIRONMENT must be "development" or "production" (it is not derived from NODE_ENV).',
    );
  }
  if (!cfg.apiKey) {
    problems.push('VTUGATE_API_KEY is not set.');
  }
  if (!cfg.productionMerchantEmail) {
    problems.push(
      'VTUGATE_PRODUCTION_MERCHANT_EMAIL is not set, so the VTUGate merchant cannot be matched to an environment.',
    );
  }
  if (!merchant) {
    problems.push(
      `Could not read the VTUGate merchant identity${merchantError ? `: ${merchantError}` : ''}.`,
    );
  }

  if (env && merchant && cfg.productionMerchantEmail) {
    const isProductionMerchant =
      merchant.email.trim().toLowerCase() === cfg.productionMerchantEmail;
    if (env === 'production' && !isProductionMerchant) {
      problems.push(
        `PAYMENT_ENVIRONMENT=production but VTUGATE_API_KEY belongs to merchant ${merchant.email}, not the production merchant.`,
      );
    }
    if (env === 'development' && isProductionMerchant) {
      problems.push(
        'PAYMENT_ENVIRONMENT=development but VTUGATE_API_KEY belongs to the PRODUCTION VTUGate merchant. Use a separate development merchant account.',
      );
    }
  }

  const enabled = problems.length === 0;
  return {
    environment: env,
    prismaEnvironment:
      env === 'production'
        ? PaymentEnvironment.PRODUCTION
        : env === 'development'
          ? PaymentEnvironment.DEVELOPMENT
          : null,
    refPrefix: env ? REF_PREFIX[env] : '',
    foreignRefPrefix: env
      ? REF_PREFIX[env === 'production' ? 'development' : 'production']
      : '',
    enabled,
    reconcileEnabled: enabled && cfg.reconcileEnabled,
    webhookAutoRegister: enabled && cfg.webhookAutoRegister,
    problems,
    merchant,
    keyFingerprint: keyFingerprint(cfg.apiKey),
  };
}

export function parseMerchantIdentity(raw: unknown): MerchantIdentity | null {
  const root =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const data =
    root.data && typeof root.data === 'object'
      ? (root.data as Record<string, unknown>)
      : {};
  const email = typeof data.email === 'string' ? data.email : '';
  if (!email) {
    return null;
  }
  return {
    email,
    businessName:
      typeof data.business_name === 'string' ? data.business_name : '',
  };
}
