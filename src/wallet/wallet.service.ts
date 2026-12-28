import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  FundingEventSource,
  FundingEventStatus,
  FundingRefOrigin,
  PaymentEnvironment,
  Prisma,
  WalletLedgerType,
} from '@prisma/client';
import * as crypto from 'crypto';
import { PrismaService } from 'src/prisma/prisma.service';
import {
  pickNumber,
  pickString,
  nigerianPhoneForVirtualAccount,
} from 'src/integrations/vtugate-response.util';
import { WALLET_FUNDING_CHANNEL } from './funding/wallet-funding.types';
import type { WalletFundingChannel } from './funding/wallet-funding.types';
import {
  mergeLiveAccountFees,
  parseVirtualAccounts,
} from './funding/parse-funding-fee';
import { FundingEnvironmentService } from './funding/funding-environment.service';
import type { FundingEnvironmentState } from './funding/funding-environment';
import {
  decideFundingOwnership,
  isEnvironmentRef,
  parseProviderDate,
} from './funding/funding-ownership';
import { redactPayload } from './funding/funding-redact';
import {
  FundingReversalError,
  reverseFundingCredit,
} from './funding/funding-reversal';
import {
  WalletInsufficientException,
  WalletKycRequiredException,
} from './wallet.errors';
import {
  customerLedgerLabel,
  customerVisibleLedgerWhere,
  hasNetWalletRefund,
  ledgerBalanceFromRows,
  ledgerDirection,
  roundMoney,
  ledgerPageParams,
  ledgerRowStatus,
} from './wallet-ledger.util';

const FUNDING_PROVIDER = 'vtugate';

type FundingEventInput = {
  externalRef: string;
  amount: number;
  eventRef: string;
  source?: FundingEventSource;
  providerDate?: Date | null;
  receivingAccount?: string | null;
  payload?: unknown;
  note?: string;
};

export type FundingEventOutcome = {
  credited: boolean;
  duplicate?: boolean;
  status?: FundingEventStatus;
  reason?: string;
  balance?: number;
};

export type VirtualAccountDto = {
  provider: string;
  bankName: string;
  acctNum: string;
  acctName: string;
  status: string;
  feeType?: string;
  feeFlat?: number;
  feePercent?: number;
};

function toMoney(value: Prisma.Decimal | number | string | null | undefined) {
  return Number(value ?? 0);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function parseAccounts(raw: unknown): VirtualAccountDto[] {
  return parseVirtualAccounts(raw);
}

function hashBvn(bvn: string) {
  return crypto.createHash('sha256').update(bvn).digest('hex');
}

function vtuGateAccountErrors(raw: unknown): string {
  const root = asRecord(raw);
  const data = asRecord(root.data);
  const errors = asRecord(data.errors ?? root.errors);
  const parts = Object.entries(errors)
    .map(([provider, msg]) => `${provider}: ${String(msg)}`)
    .filter((line) => line.length > 2);
  const message = pickString(root, ['message']) || '';
  if (parts.length && message) {
    return `${message} (${parts.join('; ')})`;
  }
  if (parts.length) {
    return parts.join('; ');
  }
  return message || 'Unable to create a virtual account with any provider';
}

function isIdentityAlreadyIssued(raw: unknown) {
  const text = `${vtuGateAccountErrors(raw)} ${JSON.stringify(raw ?? {})}`;
  return /already match an existing|won't issue a second|wont issue a second/i.test(
    text,
  );
}

function emptyReconcileSummary() {
  return {
    skipped: false,
    seen: 0,
    credited: 0,
    quarantined: 0,
    foreign: 0,
    duplicate: 0,
    rejected: 0,
  };
}

function fundingHistoryRows(raw: unknown): unknown[] {
  const data = asRecord(raw).data;
  if (Array.isArray(data)) {
    return data;
  }
  const inner = asRecord(data).data;
  return Array.isArray(inner) ? inner : [];
}

@Injectable()
export class WalletService implements OnModuleInit {
  private readonly logger = new Logger(WalletService.name);
  private readonly liveFeeCache = new Map<
    string,
    { at: number; accounts: VirtualAccountDto[] }
  >();
  private static readonly LIVE_FEE_TTL_MS = 10 * 60 * 1000;
  private readonly fundingCheckAt = new Map<string, number>();
  private static readonly FUNDING_CHECK_MIN_MS = 10 * 1000;
  private reconcileRunning = false;

  constructor(
    private prisma: PrismaService,
    @Inject(WALLET_FUNDING_CHANNEL)
    private fundingChannel: WalletFundingChannel,
    private config: ConfigService,
    private fundingEnv: FundingEnvironmentService,
  ) {}

  async onModuleInit() {
    const state = await this.fundingEnv.ready();
    if (state.webhookAutoRegister) {
      await this.registerWebhookUrl();
    } else {
      this.logger.log(
        '[FUNDING] VTUGate webhook URL not re-registered (set VTUGATE_WEBHOOK_AUTO_REGISTER=true on the one server that owns the merchant webhook)',
      );
    }
  }

  fundingState(): Promise<FundingEnvironmentState> {
    return this.fundingEnv.ready();
  }

  async syncBalanceFromLedger(userId: string) {
    const rows = await this.prisma.walletLedger.findMany({
      where: { userId },
      select: { type: true, amount: true },
    });
    const balance = ledgerBalanceFromRows(
      rows.map((row) => ({ type: row.type, amount: toMoney(row.amount) })),
    );
    await this.prisma.wallet.updateMany({
      where: { userId },
      data: { balance },
    });
    this.logger.log(
      `[WALLET] synced ledger balance user=${userId} balance=${balance}`,
    );
    return balance;
  }

  private publicWebhookUrl(): string | null {
    const base = (
      this.config.get<string>('PUBLIC_API_URL') ||
      this.config.get<string>('API_PUBLIC_URL') ||
      ''
    )
      .trim()
      .replace(/\/$/, '');
    if (!base || !/^https:\/\//i.test(base)) {
      return null;
    }
    return `${base}/payments/vtugate-webhook`;
  }

  async registerWebhookUrl() {
    const state = await this.fundingEnv.ready();
    if (!state.enabled) {
      this.logger.warn(
        '[FUNDING] refusing to register the VTUGate webhook: funding is disabled in this environment',
      );
      return;
    }
    const url = this.publicWebhookUrl();
    if (!url) {
      this.logger.warn(
        'Skipping VTUGate webhook registration — set PUBLIC_API_URL to an https API origin',
      );
      return;
    }
    try {
      if (!this.fundingChannel.registerWebhook) {
        return;
      }
      await this.fundingChannel.registerWebhook(url);
      this.logger.log(
        `Funding webhook URL saved (${this.fundingChannel.name}): ${url}`,
      );
    } catch (err) {
      this.logger.error(
        `Failed to set funding webhook URL: ${err instanceof Error ? err.message : err}`,
      );
    }
  }

  private maskBvn(bvn?: string | null) {
    const digits = String(bvn || '').replace(/\D/g, '');
    if (digits.length < 4) {
      return null;
    }
    return digits.slice(-4);
  }

  private serializeWallet(wallet: {
    balance: Prisma.Decimal | number;
    kycComplete: boolean;
    accounts: unknown;
    externalRef: string;
    user?: { bvn?: string | null; middleName?: string | null } | null;
  }) {
    return {
      balance: Math.max(0, toMoney(wallet.balance)),
      kycComplete: wallet.kycComplete,
      hasBvn: Boolean(wallet.user?.bvn),
      bvnLast4: this.maskBvn(wallet.user?.bvn),
      middleName: wallet.user?.middleName || null,
      externalRef: wallet.externalRef,
      accounts: parseAccounts(wallet.accounts),
    };
  }

  /**
   * Balance only, for frequent polling. Reads one database row and never
   * calls VTUGate (unlike getWallet, which refreshes live account fees).
   */
  async getBalance(userId: string) {
    const wallet = await this.prisma.wallet.findUnique({
      where: { userId },
      select: { balance: true, updatedAt: true },
    });
    return {
      balance: wallet ? toMoney(wallet.balance) : 0,
      updatedAt: wallet?.updatedAt ?? null,
    };
  }

  async getWallet(userId: string) {
    const fundingEnabled = (await this.fundingEnv.ready()).enabled;
    const wallet = await this.prisma.wallet.findUnique({
      where: { userId },
      include: { user: { select: { bvn: true, middleName: true } } },
    });
    if (!wallet) {
      return {
        balance: 0,
        kycComplete: false,
        hasBvn: false,
        bvnLast4: null,
        middleName: null,
        externalRef: userId,
        accounts: [] as VirtualAccountDto[],
        simulateEnabled: this.simulateEnabled(),
        fundingEnabled,
      };
    }
    const serialized = this.serializeWallet(wallet);
    const accounts = await this.attachLiveFundingFees(
      wallet,
      serialized.accounts,
    );
    return {
      ...serialized,
      accounts,
      simulateEnabled: this.simulateEnabled(),
      fundingEnabled,
    };
  }

  /**
   * Overlay VTUGate live `fee` (flat or %) onto stored accounts. Deduction
   * in the UI is computed from these values and the amount the user will send.
   */
  private async attachLiveFundingFees(
    wallet: { id: string; externalRef: string; accounts: unknown },
    stored: VirtualAccountDto[],
  ): Promise<VirtualAccountDto[]> {
    if (!stored.length || !this.fundingChannel.listCustomers) {
      return stored;
    }

    const cached = this.liveFeeCache.get(wallet.id);
    const now = Date.now();
    if (
      cached &&
      now - cached.at < WalletService.LIVE_FEE_TTL_MS &&
      cached.accounts.some((a) => a.feeFlat != null || a.feePercent != null)
    ) {
      return mergeLiveAccountFees(stored, cached.accounts);
    }

    try {
      const listed = await this.fundingChannel.listCustomers({
        page: 1,
        limit: 100,
      });
      const listedRows = Array.isArray((listed as { data?: unknown })?.data)
        ? (listed as { data: unknown[] }).data
        : [];
      const own = listedRows.find((row) => {
        const rec = asRecord(row);
        const ref = pickString(rec, ['external_ref', 'externalRef']) || '';
        return ref === wallet.externalRef;
      });
      const parser = this.fundingChannel.parseListedAccounts
        ? (raw: unknown) => this.fundingChannel.parseListedAccounts!(raw)
        : parseAccounts;
      const live = parser(own ?? listed);
      this.liveFeeCache.set(wallet.id, { at: now, accounts: live });
      const merged = mergeLiveAccountFees(stored, live);
      const changed = merged.some((account, index) => {
        const before = stored[index];
        return (
          account.feeFlat !== before?.feeFlat ||
          account.feePercent !== before?.feePercent ||
          account.feeType !== before?.feeType
        );
      });
      if (changed) {
        await this.prisma.wallet.update({
          where: { id: wallet.id },
          data: { accounts: merged as unknown as Prisma.InputJsonValue },
        });
      }
      return merged;
    } catch (err) {
      this.logger.warn(
        `[WALLET] live funding-fee refresh skipped: ${err instanceof Error ? err.message : err}`,
      );
      return stored;
    }
  }

  /**
   * Test credits are never available in production, even if
   * ALLOW_WALLET_SIMULATE=true is set by mistake.
   * Local/dev/staging: require ALLOW_WALLET_SIMULATE=true.
   */
  private simulateEnabled() {
    const nodeEnv = String(this.config.get('NODE_ENV') || '')
      .trim()
      .toLowerCase();
    const appEnv = String(
      this.config.get('APP_ENV') || this.config.get('ENVIRONMENT') || '',
    )
      .trim()
      .toLowerCase();
    if (
      nodeEnv === 'production' ||
      appEnv === 'production' ||
      appEnv === 'prod'
    ) {
      return false;
    }
    const publicApi = String(this.config.get('PUBLIC_API_URL') || '');
    if (/api\.credinet\.net/i.test(publicApi)) {
      return false;
    }
    const nonProd =
      !nodeEnv ||
      nodeEnv === 'development' ||
      nodeEnv === 'dev' ||
      nodeEnv === 'test' ||
      appEnv === 'local' ||
      appEnv === 'development' ||
      appEnv === 'dev' ||
      appEnv === 'staging' ||
      appEnv === 'stage';
    if (!nonProd) {
      return false;
    }
    return this.config.get<string>('ALLOW_WALLET_SIMULATE') === 'true';
  }

  async getLedger(
    userId: string,
    page = 1,
    limit = 10,
    audience: 'customer' | 'admin' = 'customer',
  ) {
    const paging = ledgerPageParams(page, limit);
    // Customers don't see corrected funding: a reversed deposit and its
    // reversal net to zero. Admins see both rows for audit.
    let where: Prisma.WalletLedgerWhereInput = { userId };
    if (audience === 'customer') {
      const reversed = await this.prisma.walletLedger.findMany({
        where: { userId, type: WalletLedgerType.DEBIT_FUND_REVERSAL },
        select: { reversesLedgerId: true },
      });
      const hiddenIds = reversed
        .map((r) => r.reversesLedgerId)
        .filter((id): id is string => Boolean(id));
      const base = customerVisibleLedgerWhere(userId);
      where = {
        ...base,
        NOT: [
          ...base.NOT,
          { type: WalletLedgerType.DEBIT_FUND_REVERSAL },
          ...(hiddenIds.length ? [{ id: { in: hiddenIds } }] : []),
        ],
      };
    }
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.walletLedger.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: paging.skip,
        take: paging.take,
      }),
      this.prisma.walletLedger.count({ where }),
    ]);
    const purchaseIds = [
      ...new Set(rows.map((row) => row.transactionId).filter(Boolean)),
    ] as string[];
    const fundIds = rows
      .filter((row) => row.type === WalletLedgerType.CREDIT_FUND)
      .map((row) => row.id);
    const reversedOriginalIds = rows
      .map((row) => row.reversesLedgerId)
      .filter(Boolean) as string[];
    const [purchases, reversals, originals] = await Promise.all([
      purchaseIds.length
        ? this.prisma.transaction.findMany({
            where: { id: { in: purchaseIds } },
            select: {
              id: true,
              reference: true,
              type: true,
              status: true,
              failureReason: true,
            },
          })
        : Promise.resolve([]),
      fundIds.length
        ? this.prisma.walletLedger.findMany({
            where: { reversesLedgerId: { in: fundIds } },
            select: { id: true, reversesLedgerId: true, note: true },
          })
        : Promise.resolve([]),
      reversedOriginalIds.length
        ? this.prisma.walletLedger.findMany({
            where: { id: { in: reversedOriginalIds } },
            select: { id: true, vtugateEventRef: true },
          })
        : Promise.resolve([]),
    ]);
    const purchaseById = new Map(purchases.map((tx) => [tx.id, tx]));
    const reversalByOriginal = new Map(
      reversals.map((r) => [r.reversesLedgerId as string, r]),
    );
    const originalById = new Map(originals.map((o) => [o.id, o]));
    const totalPages = Math.max(Math.ceil(total / paging.limit), 1);
    const transactions = rows.map((row) => {
      const purchase = row.transactionId
        ? purchaseById.get(row.transactionId)
        : undefined;
      const type = row.type;
      const label = customerLedgerLabel(type);
      const reversal = reversalByOriginal.get(row.id);
      const original = row.reversesLedgerId
        ? originalById.get(row.reversesLedgerId)
        : undefined;
      const description = row.note?.trim() || label;
      return {
        id: row.id,
        transactionId: row.transactionId,
        reference:
          purchase?.reference ||
          row.vtugateEventRef ||
          original?.vtugateEventRef ||
          null,
        type,
        label,
        description,
        serviceType: purchase?.type || null,
        amount: toMoney(row.amount),
        direction: ledgerDirection(type),
        status: ledgerRowStatus(type, purchase?.status, Boolean(reversal)),
        refunded: type === WalletLedgerType.CREDIT_REFUND,
        refundReason:
          type === WalletLedgerType.CREDIT_REFUND
            ? row.note || purchase?.failureReason || null
            : null,
        reversed: Boolean(reversal),
        reversalLedgerId: reversal?.id ?? null,
        reversesLedgerId: row.reversesLedgerId ?? null,
        reversalReason: reversal?.note ?? null,
        note: row.note,
        balanceAfter: toMoney(row.balanceAfter),
        createdAt: row.createdAt,
      };
    });
    const pagination = {
      page: paging.page,
      limit: paging.limit,
      total,
      totalPages,
      hasNextPage: paging.page < totalPages,
      hasPreviousPage: paging.page > 1,
    };
    return {
      data: transactions,
      transactions,
      pagination,
      meta: pagination,
    };
  }

  async completeKyc(
    userId: string,
    dto: { bvn: string; middleName?: string; phone?: string },
  ) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new BadRequestException('User not found');
    }

    const bvn = dto.bvn.replace(/\D/g, '');
    if (bvn.length !== 11) {
      throw new BadRequestException('BVN must be 11 digits');
    }

    const phoneSource = dto.phone?.trim() || user.phone;
    const vaPhone = nigerianPhoneForVirtualAccount(phoneSource);
    if (!vaPhone) {
      throw new BadRequestException(
        'Your phone number is not a valid Nigerian mobile (use 11 digits like 08012345678). Update it on this form, then try again.',
      );
    }

    const other = await this.prisma.user.findFirst({
      where: {
        bvn,
        id: { not: userId },
        wallet: { is: { kycComplete: true } },
      },
      select: { email: true },
    });
    if (other?.email) {
      throw new BadRequestException(
        `This BVN already has a CrediNet wallet (${other.email}). Log in to that account, or delete that user so this identity can be reused.`,
      );
    }

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        bvn,
        phone: vaPhone,
        ...(dto.middleName !== undefined
          ? { middleName: dto.middleName.trim() || null }
          : {}),
      },
    });

    const refreshed = await this.prisma.user.findUnique({
      where: { id: userId },
    });
    if (!refreshed) {
      throw new BadRequestException('User not found');
    }

    const state = await this.fundingEnv.ready();
    if (!state.enabled) {
      throw new BadRequestException(
        'Wallet funding is not available on this server right now. Please contact support.',
      );
    }
    const issueRef = `${state.refPrefix}${userId}`;

    const recovered = await this.recoverExistingAccounts(userId, bvn, state);
    if (recovered.accounts.length) {
      return this.saveIssuedAccounts(
        userId,
        recovered.externalRef,
        recovered.accounts,
        recovered.origin,
      );
    }

    let raw: unknown;
    try {
      // New VTUGate customers carry the environment prefix ("live_"/"dev_")
      // so a deposit can always be traced to the environment that made it.
      const issued = await this.fundingChannel.issueAccounts({
        externalRef: issueRef,
        firstName: refreshed.firstName,
        middleName: refreshed.middleName || '',
        lastName: refreshed.lastName,
        phone: vaPhone,
        email: refreshed.email,
        bvn,
      });
      raw = issued.raw;
      if (issued.accounts.length) {
        return this.saveIssuedAccounts(
          userId,
          issueRef,
          issued.accounts as VirtualAccountDto[],
          FundingRefOrigin.ISSUED,
        );
      }
    } catch (err: any) {
      const fallback = await this.recoverExistingAccounts(userId, bvn, state);
      if (fallback.accounts.length) {
        return this.saveIssuedAccounts(
          userId,
          fallback.externalRef,
          fallback.accounts,
          fallback.origin,
        );
      }
      const message =
        err?.response?.data?.message ||
        err?.message ||
        'Could not create virtual account. Check BVN and try again.';
      throw new BadRequestException(message);
    }

    let accounts = parseAccounts(raw);
    let externalRef = issueRef;
    let origin: FundingRefOrigin = FundingRefOrigin.ISSUED;

    if (!accounts.length || isIdentityAlreadyIssued(raw)) {
      const fallback = await this.recoverExistingAccounts(userId, bvn, state);
      if (fallback.accounts.length) {
        accounts = fallback.accounts;
        externalRef = fallback.externalRef;
        origin = fallback.origin;
      } else if (isIdentityAlreadyIssued(raw)) {
        // VTUGate allows one customer per BVN per merchant. The existing
        // customer is not one this environment can prove it owns.
        throw new BadRequestException(
          'This BVN already has virtual accounts on our payment provider that are not linked to this account. Please contact support.',
        );
      }
    }

    if (!accounts.length) {
      throw new BadRequestException(vtuGateAccountErrors(raw));
    }

    return this.saveIssuedAccounts(userId, externalRef, accounts, origin);
  }

  /**
   * Deleting a user removes the wallet and its ledger, but every funding
   * reference it ever saw stays in FundingEvent, so re-registering with the
   * same BVN can never re-credit old deposits.
   */
  async archiveUserWallet(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { bvn: true, wallet: true },
    });
    const accounts = parseAccounts(user?.wallet?.accounts ?? []);
    if (user?.bvn && accounts.length) {
      await this.persistCustomerMap(
        user.bvn,
        user.wallet?.externalRef || userId,
        accounts,
      );
    }

    const credited = await this.prisma.walletLedger.findMany({
      where: {
        userId,
        type: WalletLedgerType.CREDIT_FUND,
        vtugateEventRef: { not: null },
      },
    });
    if (credited.length) {
      await this.prisma.fundingEvent.createMany({
        data: credited.map((row) => ({
          provider: FUNDING_PROVIDER,
          providerRef: row.vtugateEventRef as string,
          environment: PaymentEnvironment.LEGACY,
          status: FundingEventStatus.CREDITED,
          source: FundingEventSource.LEDGER_BACKFILL,
          reason: 'Recorded when the wallet was archived',
          externalRef: user?.wallet?.externalRef ?? null,
          amount: row.amount,
          walletId: row.walletId,
          userId,
          ledgerId: row.id,
        })),
        skipDuplicates: true,
      });
    }
    await this.prisma.fundingEvent.updateMany({
      where: { userId },
      data: { reason: 'Wallet archived (user deleted); kept for audit' },
    });

    await this.prisma.walletLedger.deleteMany({ where: { userId } });
    await this.prisma.wallet.deleteMany({ where: { userId } });
  }

  private async persistCustomerMap(
    bvn: string,
    externalRef: string,
    accounts: VirtualAccountDto[],
  ) {
    if (!bvn || !accounts.length) {
      return;
    }
    await this.prisma.vtugateCustomerMap.upsert({
      where: { bvnHash: hashBvn(bvn) },
      create: {
        bvnHash: hashBvn(bvn),
        externalRef,
        accounts: accounts as unknown as Prisma.InputJsonValue,
      },
      update: {
        externalRef,
        accounts: accounts as unknown as Prisma.InputJsonValue,
      },
    });
  }

  /**
   * Finds VTUGate accounts this user may already have. Only refs this
   * database created (or recorded for this BVN) are used. Refs carrying the
   * other environment's prefix are never linked, and unrelated "orphan"
   * customers are never handed out.
   */
  private async recoverExistingAccounts(
    userId: string,
    bvn: string,
    state: FundingEnvironmentState,
  ): Promise<{
    accounts: VirtualAccountDto[];
    externalRef: string;
    origin: FundingRefOrigin;
  }> {
    const empty = {
      accounts: [] as VirtualAccountDto[],
      externalRef: `${state.refPrefix}${userId}`,
      origin: FundingRefOrigin.ISSUED as FundingRefOrigin,
    };
    const originFor = (ref: string): FundingRefOrigin =>
      ref === userId || ref === `${state.refPrefix}${userId}`
        ? FundingRefOrigin.ISSUED
        : FundingRefOrigin.RECOVERED;
    const usable = (ref: string) =>
      Boolean(ref) && !isEnvironmentRef(ref, state.foreignRefPrefix);

    const mapped = await this.prisma.vtugateCustomerMap.findUnique({
      where: { bvnHash: hashBvn(bvn) },
    });
    const mappedAccounts = parseAccounts(mapped?.accounts ?? []);
    if (mapped && mappedAccounts.length && usable(mapped.externalRef)) {
      return {
        accounts: mappedAccounts,
        externalRef: mapped.externalRef,
        origin: originFor(mapped.externalRef),
      };
    }

    try {
      const listed = this.fundingChannel.listCustomers
        ? await this.fundingChannel.listCustomers({ page: 1, limit: 100 })
        : { data: [] };
      const rows = Array.isArray((listed as any)?.data)
        ? ((listed as any).data as unknown[])
        : [];
      const wantedRefs = new Set(
        [userId, `${state.refPrefix}${userId}`, mapped?.externalRef].filter(
          (ref): ref is string => Boolean(ref) && usable(ref as string),
        ),
      );
      for (const row of rows) {
        const rec = asRecord(row);
        const ref = pickString(rec, ['external_ref', 'externalRef']) || '';
        const accounts = parseAccounts(rec);
        if (wantedRefs.has(ref) && accounts.length) {
          return { accounts, externalRef: ref, origin: originFor(ref) };
        }
      }
    } catch (err) {
      this.logger.warn(
        `[WALLET] listCustomers failed during recover: ${err instanceof Error ? err.message : err}`,
      );
    }

    const own = await this.prisma.wallet.findUnique({ where: { userId } });
    const ownAccounts = parseAccounts(own?.accounts ?? []);
    if (own && ownAccounts.length) {
      return {
        accounts: ownAccounts,
        externalRef: own.externalRef,
        origin: own.externalRefOrigin,
      };
    }

    return empty;
  }

  private async saveIssuedAccounts(
    userId: string,
    externalRef: string,
    accounts: VirtualAccountDto[],
    origin: FundingRefOrigin,
  ) {
    const clash = await this.prisma.wallet.findFirst({
      where: { externalRef, userId: { not: userId } },
    });
    if (clash) {
      throw new BadRequestException(
        'This BVN already has a CrediNet wallet on another account. Delete that user first to reuse the virtual account.',
      );
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { bvn: true },
    });
    await this.persistCustomerMap(user?.bvn || '', externalRef, accounts);

    const current = await this.prisma.wallet.findUnique({ where: { userId } });
    const refChanged = !current || current.externalRef !== externalRef;
    const now = new Date();
    const wallet = await this.prisma.wallet.upsert({
      where: { userId },
      create: {
        userId,
        externalRef,
        kycComplete: true,
        accounts: accounts as unknown as Prisma.InputJsonValue,
        externalRefOrigin: origin,
        externalRefLinkedAt: now,
      },
      update: {
        kycComplete: true,
        externalRef,
        accounts: accounts as unknown as Prisma.InputJsonValue,
        // Re-linking moves the cutoff forward: deposits made before this
        // moment are never auto-credited to this wallet.
        ...(refChanged
          ? { externalRefOrigin: origin, externalRefLinkedAt: now }
          : {}),
      },
      include: { user: { select: { bvn: true, middleName: true } } },
    });
    this.logger.log(
      `[WALLET] linked user=${userId} externalRef=${externalRef} origin=${refChanged ? origin : current?.externalRefOrigin} refChanged=${refChanged}`,
    );

    return {
      ...this.serializeWallet(wallet),
      simulateEnabled: this.simulateEnabled(),
      fundingEnabled: true,
    };
  }

  async simulateFunding(userId: string, amount: number) {
    if (!this.simulateEnabled()) {
      throw new BadRequestException(
        'Test funding is disabled. Use a bank transfer to your virtual account, or enable ALLOW_WALLET_SIMULATE only on local/staging.',
      );
    }

    const naira = Number(amount);
    if (!Number.isFinite(naira) || naira < 50 || naira > 50_000) {
      throw new BadRequestException(
        'Test amount must be between ₦50 and ₦50,000',
      );
    }

    const wallet = await this.prisma.wallet.upsert({
      where: { userId },
      create: {
        userId,
        externalRef: userId,
        kycComplete: true,
        accounts: [],
        balance: 0,
      },
      update: {
        kycComplete: true,
      },
    });

    const after = await this.prisma.wallet.update({
      where: { id: wallet.id },
      data: { balance: { increment: naira } },
    });

    await this.prisma.walletLedger.create({
      data: {
        walletId: wallet.id,
        userId,
        type: WalletLedgerType.CREDIT_FUND,
        amount: naira,
        balanceAfter: after.balance,
        note: 'Local test credit (ALLOW_WALLET_SIMULATE)',
      },
    });

    const fresh = await this.prisma.wallet.findUnique({
      where: { id: wallet.id },
      include: { user: { select: { bvn: true, middleName: true } } },
    });
    return {
      ...this.serializeWallet(fresh!),
      simulateEnabled: true,
    };
  }

  async debitPurchase(params: {
    userId: string;
    amount: number;
    transactionId: string;
    note?: string;
  }) {
    const amount = Number(params.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException('Invalid debit amount');
    }

    const wallet = await this.prisma.wallet.findUnique({
      where: { userId: params.userId },
    });
    if (!wallet || !wallet.kycComplete) {
      throw new WalletKycRequiredException();
    }

    const available = Math.max(0, toMoney(wallet.balance));
    if (available < amount) {
      throw new WalletInsufficientException(available, amount);
    }

    const updated = await this.prisma.wallet.updateMany({
      where: { userId: params.userId, balance: { gte: amount } },
      data: { balance: { decrement: amount } },
    });
    if (updated.count !== 1) {
      throw new WalletInsufficientException(available, amount);
    }

    const after = await this.prisma.wallet.findUnique({
      where: { userId: params.userId },
    });
    await this.prisma.walletLedger.create({
      data: {
        walletId: wallet.id,
        userId: params.userId,
        type: WalletLedgerType.DEBIT_PURCHASE,
        amount,
        balanceAfter: after?.balance ?? 0,
        transactionId: params.transactionId,
        note: params.note || 'Purchase',
      },
    });
  }

  async creditRefund(params: {
    userId: string;
    amount: number;
    transactionId?: string;
    note?: string;
  }) {
    const amount = Number(params.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      return { credited: false };
    }

    if (params.transactionId) {
      const [credits, clawbacks] = await Promise.all([
        this.prisma.walletLedger.count({
          where: {
            transactionId: params.transactionId,
            type: WalletLedgerType.CREDIT_REFUND,
          },
        }),
        this.prisma.walletLedger.count({
          where: {
            transactionId: params.transactionId,
            type: WalletLedgerType.ADJUST,
            note: { contains: 'false refund' },
          },
        }),
      ]);
      if (hasNetWalletRefund(credits, clawbacks)) {
        this.logger.log(
          `[WALLET] skip duplicate refund for tx ${params.transactionId}`,
        );
        return { credited: false, duplicate: true };
      }
    }

    const wallet = await this.ensureWalletRow(params.userId);
    const after = await this.prisma.wallet.update({
      where: { id: wallet.id },
      data: { balance: { increment: amount } },
    });
    await this.prisma.walletLedger.create({
      data: {
        walletId: wallet.id,
        userId: params.userId,
        type: WalletLedgerType.CREDIT_REFUND,
        amount,
        balanceAfter: after.balance,
        transactionId: params.transactionId,
        note: params.note || 'Refund to wallet',
      },
    });
    return { credited: true };
  }

  /**
   * The only path that credits a provider deposit. One database transaction:
   * 1. Reserve the provider reference in FundingEvent. The unique key
   *    (provider, providerRef) makes webhook retries, reconciliation re-runs
   *    and concurrent deliveries no-ops.
   * 2. Decide ownership (environment prefix, wallet link, link time,
   *    receiving account). Anything unproven is QUARANTINED, not credited.
   * 3. Only if verified: increment the balance and write the ledger row.
   */
  async applyFundingEvent(
    params: FundingEventInput,
  ): Promise<FundingEventOutcome> {
    const state = await this.fundingEnv.ready();
    const source = params.source ?? FundingEventSource.WEBHOOK;
    const amount = roundMoney(Number(params.amount));
    const providerRef = String(params.eventRef || '').trim();
    const externalRef = String(params.externalRef || '').trim();
    const logCtx = `env=${state.environment ?? 'unset'} merchant=${state.merchant?.email ?? 'unknown'} source=${source} externalRef=${externalRef} ref=${providerRef} amount=${amount}`;

    if (!providerRef || !externalRef) {
      this.logger.error(`[FUNDING] missing reference | ${logCtx}`);
      return { credited: false, status: FundingEventStatus.REJECTED };
    }
    if (!state.enabled) {
      // Nothing is written: once this server is configured correctly the
      // same reference can still be processed (provider retry / reconcile).
      this.logger.error(
        `[FUNDING] refused, funding disabled (${state.problems.join(' | ')}) | ${logCtx}`,
      );
      return {
        credited: false,
        status: FundingEventStatus.REJECTED,
        reason: 'FUNDING_DISABLED',
      };
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const seen = await tx.fundingEvent.findUnique({
          where: {
            provider_providerRef: { provider: FUNDING_PROVIDER, providerRef },
          },
        });
        if (seen) {
          if (Number(seen.amount) !== amount) {
            this.logger.warn(
              `[FUNDING] duplicate with different amount (stored ${Number(seen.amount)}) | ${logCtx}`,
            );
          }
          return { credited: false, duplicate: true, status: seen.status };
        }
        const legacy = await tx.walletLedger.findUnique({
          where: { vtugateEventRef: providerRef },
        });
        if (legacy) {
          return {
            credited: false,
            duplicate: true,
            status: FundingEventStatus.CREDITED,
          };
        }

        const wallet = await tx.wallet.findUnique({ where: { externalRef } });
        const decision = decideFundingOwnership(
          state,
          {
            externalRef,
            providerRef,
            amount,
            providerDate: params.providerDate ?? null,
            receivingAccount: params.receivingAccount ?? null,
            requireProviderDate: source === FundingEventSource.RECONCILE,
          },
          wallet,
        );

        const event = await tx.fundingEvent.create({
          data: {
            provider: FUNDING_PROVIDER,
            providerRef,
            environment: state.prismaEnvironment ?? PaymentEnvironment.LEGACY,
            status: decision.status,
            source,
            reason: decision.reason,
            externalRef,
            amount: Number.isFinite(amount) ? amount : 0,
            receivingAccount: params.receivingAccount ?? null,
            providerDate: params.providerDate ?? null,
            walletId: wallet?.id ?? null,
            userId: wallet?.userId ?? null,
            merchantEmail: state.merchant?.email ?? null,
            payload: params.payload
              ? (redactPayload(params.payload) as Prisma.InputJsonValue)
              : undefined,
          },
        });

        if (decision.status !== FundingEventStatus.CREDITED || !wallet) {
          this.logger.warn(
            `[FUNDING] ${decision.status} ${decision.reason} | ${logCtx}`,
          );
          return {
            credited: false,
            status: decision.status,
            reason: decision.reason,
          };
        }

        const after = await tx.wallet.update({
          where: { id: wallet.id },
          data: { balance: { increment: amount } },
        });
        const ledger = await tx.walletLedger.create({
          data: {
            walletId: wallet.id,
            userId: wallet.userId,
            type: WalletLedgerType.CREDIT_FUND,
            amount,
            balanceAfter: after.balance,
            vtugateEventRef: providerRef,
            note:
              params.note ||
              (source === FundingEventSource.RECONCILE
                ? 'Reconciled from funding-history'
                : `Inbound funding ${providerRef}`),
          },
        });
        await tx.fundingEvent.update({
          where: { id: event.id },
          data: { ledgerId: ledger.id },
        });

        this.logger.log(
          `[FUNDING] CREDITED | ${logCtx} | wallet=${wallet.id} balanceAfter=${toMoney(after.balance)}`,
        );
        return {
          credited: true,
          status: FundingEventStatus.CREDITED,
          balance: toMoney(after.balance),
        };
      });
    } catch (err: any) {
      if (err?.code === 'P2002') {
        this.logger.log(`[FUNDING] duplicate ignored (race) | ${logCtx}`);
        return { credited: false, duplicate: true };
      }
      throw err;
    }
  }

  verifyWebhookSignature(rawBody: string, signature: string | undefined) {
    if (this.fundingChannel.verifyIncomingSignature) {
      return this.fundingChannel.verifyIncomingSignature(rawBody, signature);
    }
    return false;
  }

  async handleIncomingWebhook(event: any) {
    const eventName = String(event?.event ?? '').toLowerCase();
    const data = asRecord(event?.data ?? event);
    const externalRef = pickString(data, ['external_ref', 'externalRef']) || '';
    const eventRef = pickString(data, ['ref_no', 'ref', 'reference']) || '';
    const amount = pickNumber(data, ['amount']) ?? 0;

    if (eventName === 'customer.wallet.created') {
      this.logger.log('[WALLET] customer.wallet.created ignored for credit');
      return { received: true };
    }

    if (eventName !== 'customer.wallet.funded' && !eventRef) {
      this.logger.log('[WALLET] webhook ignored', { eventName });
      return { received: true };
    }

    if (!externalRef || !eventRef) {
      this.logger.error('[WALLET] funding webhook missing external_ref or ref');
      return { received: true };
    }

    const outcome = await this.applyFundingEvent({
      externalRef,
      amount,
      eventRef,
      source: FundingEventSource.WEBHOOK,
      providerDate:
        parseProviderDate(pickString(data, ['date', 'created_at'])) ??
        new Date(),
      receivingAccount:
        pickString(data, [
          'account_number',
          'acct_num',
          'accountNumber',
          'receiving_account',
        ]) || null,
      payload: event,
    });
    return { received: true, status: outcome.status ?? null };
  }

  /**
   * Compares VTUGate funding history with this database. A reference this
   * database has never seen is NOT assumed to be ours: it goes through the
   * same ownership checks as a webhook, and anything unproven is
   * quarantined. Already-seen references are skipped, so re-runs never
   * change a balance.
   */
  @Cron(CronExpression.EVERY_MINUTE)
  async reconcileFundingHistory() {
    const state = await this.fundingEnv.ready();
    if (
      !state.reconcileEnabled ||
      !this.fundingChannel.fundingHistory ||
      this.reconcileRunning
    ) {
      return { ...emptyReconcileSummary(), skipped: true };
    }
    this.reconcileRunning = true;
    try {
      const raw = await this.fundingChannel.fundingHistory({
        page: 1,
        limit: 50,
      });
      const summary = await this.applyFundingHistoryRows(
        fundingHistoryRows(raw),
      );
      if (summary.credited || summary.quarantined || summary.foreign) {
        this.logger.log(`[FUNDING] reconcile ${JSON.stringify(summary)}`);
      }
      return summary;
    } catch (err) {
      this.logger.warn(
        `[WALLET] funding-history reconcile skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
      return emptyReconcileSummary();
    } finally {
      this.reconcileRunning = false;
    }
  }

  /**
   * Called by the wallet page so a deposit shows within seconds even when
   * the VTUGate webhook does not reach this server. It reads only this
   * user's funding history and uses the same ownership checks as the
   * webhook. Limited to one provider call per user every few seconds.
   */
  async checkFundingNow(userId: string) {
    const state = await this.fundingEnv.ready();
    const wallet = await this.prisma.wallet.findUnique({
      where: { userId },
      select: { externalRef: true },
    });
    const externalRef = String(wallet?.externalRef || '').trim();
    let checked = false;
    let credited = 0;
    const now = Date.now();
    const last = this.fundingCheckAt.get(userId) ?? 0;
    if (
      externalRef &&
      state.reconcileEnabled &&
      this.fundingChannel.fundingHistory &&
      now - last >= WalletService.FUNDING_CHECK_MIN_MS
    ) {
      this.fundingCheckAt.set(userId, now);
      this.pruneFundingChecks(now);
      try {
        const raw = await this.fundingChannel.fundingHistory({
          page: 1,
          limit: 20,
          external_ref: externalRef,
        });
        // Filter here too, in case the provider ignores external_ref.
        const summary = await this.applyFundingHistoryRows(
          fundingHistoryRows(raw),
          externalRef,
        );
        checked = true;
        credited = summary.credited;
        if (summary.credited || summary.quarantined || summary.foreign) {
          this.logger.log(
            `[FUNDING] user check user=${userId} ${JSON.stringify(summary)}`,
          );
        }
      } catch (err) {
        this.logger.warn(
          `[WALLET] user funding check failed user=${userId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return { checked, credited, ...(await this.getBalance(userId)) };
  }

  private pruneFundingChecks(now: number) {
    if (this.fundingCheckAt.size < 5000) {
      return;
    }
    for (const [id, at] of this.fundingCheckAt) {
      if (now - at >= WalletService.FUNDING_CHECK_MIN_MS) {
        this.fundingCheckAt.delete(id);
      }
    }
  }

  private async applyFundingHistoryRows(
    rows: unknown[],
    onlyExternalRef?: string,
  ) {
    const summary = emptyReconcileSummary();
    for (const row of rows) {
      const rec = asRecord(row);
      const externalRef = pickString(rec, ['external_ref', 'externalRef']);
      const eventRef = pickString(rec, ['ref_no', 'ref', 'reference']);
      const amount = pickNumber(rec, ['amount']);
      const status = String(pickString(rec, ['status']) || 'success');
      if (!externalRef || !eventRef || !amount) {
        continue;
      }
      if (onlyExternalRef && externalRef !== onlyExternalRef) {
        continue;
      }
      if (!/^success/i.test(status)) {
        continue;
      }
      summary.seen += 1;
      const outcome = await this.applyFundingEvent({
        externalRef,
        amount,
        eventRef,
        source: FundingEventSource.RECONCILE,
        providerDate: parseProviderDate(
          pickString(rec, ['date', 'created_at']),
        ),
        receivingAccount:
          pickString(rec, ['account_number', 'acct_num']) || null,
        payload: rec,
      });
      if (outcome.duplicate) {
        summary.duplicate += 1;
      } else if (outcome.credited) {
        summary.credited += 1;
      } else if (outcome.status === FundingEventStatus.QUARANTINED) {
        summary.quarantined += 1;
      } else if (outcome.status === FundingEventStatus.FOREIGN) {
        summary.foreign += 1;
      } else {
        summary.rejected += 1;
      }
    }
    return summary;
  }

  // ---- Admin: funding audit, quarantine release, ownership, reversal ----

  async listFundingEvents(query: {
    status?: string;
    userId?: string;
    page?: number;
    limit?: number;
  }) {
    const paging = ledgerPageParams(query.page, query.limit ?? 25);
    const status = Object.values(FundingEventStatus).includes(
      query.status as FundingEventStatus,
    )
      ? (query.status as FundingEventStatus)
      : undefined;
    const where: Prisma.FundingEventWhereInput = {
      ...(status ? { status } : {}),
      ...(query.userId ? { userId: query.userId } : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.fundingEvent.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: paging.skip,
        take: paging.take,
      }),
      this.prisma.fundingEvent.count({ where }),
    ]);
    return {
      data: rows.map((row) => ({ ...row, amount: toMoney(row.amount) })),
      pagination: {
        page: paging.page,
        limit: paging.limit,
        total,
        totalPages: Math.max(Math.ceil(total / paging.limit), 1),
      },
    };
  }

  /** Admin view of one user's wallet funding link and this server's funding state. */
  async getWalletFundingStatus(userId: string) {
    const [wallet, state, held] = await Promise.all([
      this.prisma.wallet.findUnique({ where: { userId } }),
      this.fundingEnv.ready(),
      this.prisma.fundingEvent.count({
        where: { userId, status: FundingEventStatus.QUARANTINED },
      }),
    ]);
    return {
      walletId: wallet?.id ?? null,
      externalRef: wallet?.externalRef ?? null,
      externalRefOrigin: wallet?.externalRefOrigin ?? null,
      externalRefLinkedAt: wallet?.externalRefLinkedAt ?? null,
      heldDeposits: held,
      funding: {
        enabled: state.enabled,
        environment: state.environment,
        problems: state.problems,
      },
    };
  }

  /**
   * Admin-approved credit of one QUARANTINED event to the wallet that owns
   * its external_ref today. The status flip is conditional, so a release can
   * only happen once.
   */
  async releaseQuarantinedFunding(eventId: string, adminId: string) {
    const state = await this.fundingEnv.ready();
    if (!state.enabled) {
      throw new BadRequestException('Funding is disabled in this environment');
    }
    return this.prisma.$transaction(async (tx) => {
      const event = await tx.fundingEvent.findUnique({
        where: { id: eventId },
      });
      if (!event || event.status !== FundingEventStatus.QUARANTINED) {
        throw new BadRequestException(
          'Only QUARANTINED events can be released',
        );
      }
      const wallet = event.externalRef
        ? await tx.wallet.findUnique({
            where: { externalRef: event.externalRef },
          })
        : null;
      if (!wallet) {
        throw new BadRequestException(
          'No wallet in this database owns this customer reference',
        );
      }
      const claimed = await tx.fundingEvent.updateMany({
        where: { id: event.id, status: FundingEventStatus.QUARANTINED },
        data: {
          status: FundingEventStatus.CREDITED,
          walletId: wallet.id,
          userId: wallet.userId,
          resolvedBy: adminId,
          resolvedAt: new Date(),
          reason: `RELEASED by admin (was: ${event.reason ?? 'quarantined'})`,
        },
      });
      if (claimed.count !== 1) {
        throw new BadRequestException('Event was already resolved');
      }
      const amount = toMoney(event.amount);
      const after = await tx.wallet.update({
        where: { id: wallet.id },
        data: { balance: { increment: amount } },
      });
      const ledger = await tx.walletLedger.create({
        data: {
          walletId: wallet.id,
          userId: wallet.userId,
          type: WalletLedgerType.CREDIT_FUND,
          amount,
          balanceAfter: after.balance,
          vtugateEventRef: event.providerRef,
          note: `Funding ${event.providerRef} released after review`,
        },
      });
      await tx.fundingEvent.update({
        where: { id: event.id },
        data: { ledgerId: ledger.id },
      });
      this.logger.log(
        `[FUNDING] RELEASED ref=${event.providerRef} wallet=${wallet.id} by=${adminId}`,
      );
      return { credited: true, balance: toMoney(after.balance) };
    });
  }

  /**
   * Marks a wallet's VTUGate customer as owned by this environment only.
   * Use after confirming no other environment uses the same merchant
   * account. Future deposits then credit automatically; past ones do not.
   */
  async verifyWalletFundingOwnership(walletId: string, adminId: string) {
    const wallet = await this.prisma.wallet.findUnique({
      where: { id: walletId },
    });
    if (!wallet) {
      throw new BadRequestException('Wallet not found');
    }
    const updated = await this.prisma.wallet.update({
      where: { id: walletId },
      data: {
        externalRefOrigin: FundingRefOrigin.VERIFIED,
        externalRefLinkedAt: new Date(),
      },
    });
    this.logger.log(
      `[FUNDING] ownership VERIFIED wallet=${walletId} externalRef=${wallet.externalRef} by=${adminId}`,
    );
    return {
      walletId,
      externalRef: updated.externalRef,
      externalRefOrigin: updated.externalRefOrigin,
      externalRefLinkedAt: updated.externalRefLinkedAt,
    };
  }

  async reverseFunding(params: {
    providerRef: string;
    reason: string;
    adminId: string;
    expectedWalletId?: string;
  }) {
    const state = await this.fundingEnv.ready();
    try {
      const result = await this.prisma.$transaction((tx) =>
        reverseFundingCredit(tx, {
          providerRef: params.providerRef,
          reason: params.reason,
          approvedBy: params.adminId,
          environment: state.prismaEnvironment ?? PaymentEnvironment.LEGACY,
          expectedWalletId: params.expectedWalletId,
        }),
      );
      this.logger.log(
        `[FUNDING] REVERSED ref=${result.providerRef} wallet=${result.walletId} amount=${result.amount} balanceAfter=${result.balanceAfter} by=${params.adminId}`,
      );
      return result;
    } catch (err: any) {
      if (err instanceof FundingReversalError) {
        throw new BadRequestException(`${err.code}: ${err.message}`);
      }
      if (err?.code === 'P2002') {
        throw new BadRequestException(
          `ALREADY_REVERSED: ${params.providerRef} was already reversed`,
        );
      }
      throw err;
    }
  }

  /**
   * Sum of every wallet ledger row using the same sign rule as
   * `ledgerSignedDelta` / `ledgerBalanceFromRows`: CREDIT_* adds, every
   * other type (purchases and adjustments) subtracts. Each row is counted
   * once. Wallet.balance is not summed.
   */
  async getPlatformWalletBalance() {
    const rows = await this.prisma.$queryRaw<Array<{ total: unknown }>>`
      SELECT COALESCE(SUM(
        CASE
          WHEN "type"::text LIKE 'CREDIT%' THEN "amount"
          ELSE -"amount"
        END
      ), 0) AS total
      FROM "WalletLedger"
    `;
    const userCount = await this.prisma.wallet.count();
    return {
      totalWalletBalance: roundMoney(Number(rows[0]?.total ?? 0)),
      currency: 'NGN' as const,
      userCount,
    };
  }

  private async ensureWalletRow(userId: string) {
    const existing = await this.prisma.wallet.findUnique({
      where: { userId },
    });
    if (existing) {
      return existing;
    }
    return this.prisma.wallet.create({
      data: {
        userId,
        externalRef: userId,
        kycComplete: false,
        accounts: [],
      },
    });
  }
}
