import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  WALLET_FUNDING_CHANNEL,
  type WalletFundingChannel,
} from './wallet-funding.types';
import {
  evaluateFundingEnvironment,
  FundingEnvironmentState,
  parseMerchantIdentity,
  readFundingConfig,
} from './funding-environment';

/**
 * Resolves the payment environment once at startup and checks the VTUGate
 * merchant behind the API key. If anything does not match, funding stays
 * disabled (no virtual accounts, no credits, no webhook registration,
 * no reconciliation) and the rest of the app keeps running.
 */
@Injectable()
export class FundingEnvironmentService {
  private readonly logger = new Logger(FundingEnvironmentService.name);
  private statePromise: Promise<FundingEnvironmentState> | null = null;

  constructor(
    private config: ConfigService,
    @Inject(WALLET_FUNDING_CHANNEL)
    private fundingChannel: WalletFundingChannel,
  ) {}

  private resolvedAt = 0;
  /** A failed merchant lookup (network) is retried after this long. */
  static readonly RETRY_MS = 60_000;

  async ready(): Promise<FundingEnvironmentState> {
    if (this.statePromise) {
      const state = await this.statePromise;
      const transient = !state.merchant && Boolean(state.environment);
      if (
        !transient ||
        Date.now() - this.resolvedAt < FundingEnvironmentService.RETRY_MS
      ) {
        return state;
      }
    }
    this.resolvedAt = Date.now();
    this.statePromise = this.resolve();
    return this.statePromise;
  }

  private async resolve(): Promise<FundingEnvironmentState> {
    const cfg = readFundingConfig(this.config);
    let merchantError: string | undefined;
    let merchant: ReturnType<typeof parseMerchantIdentity> = null;
    if (cfg.apiKey && this.fundingChannel.merchantIdentity) {
      try {
        merchant = parseMerchantIdentity(
          await this.fundingChannel.merchantIdentity(),
        );
      } catch (err) {
        merchantError = err instanceof Error ? err.message : String(err);
      }
    }
    const state = evaluateFundingEnvironment(cfg, merchant, merchantError);
    const summary = `environment=${state.environment ?? 'unset'} merchant=${state.merchant?.email ?? 'unknown'} keyFingerprint=${state.keyFingerprint} reconcile=${state.reconcileEnabled} webhookAutoRegister=${state.webhookAutoRegister}`;
    if (state.enabled) {
      this.logger.log(`[FUNDING] enabled | ${summary}`);
    } else {
      this.logger.error(
        `[FUNDING] DISABLED | ${summary} | ${state.problems.join(' | ')}`,
      );
    }
    return state;
  }
}
