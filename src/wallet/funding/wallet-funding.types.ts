/**
 * Wallet funding channel (how Naira enters the CrediNet ledger).
 *
 * Purchase payments (airtime/data) debit the ledger and are independent of
 * this interface. Swap this channel to add Flutterwave "fund wallet"
 * checkout later without changing debit/refund.
 */
export const WALLET_FUNDING_CHANNEL = 'WALLET_FUNDING_CHANNEL';
export type IssuedFundingAccount = {
  provider: string;
  bankName: string;
  acctNum: string;
  acctName: string;
  status: string;
  feeType?: string;
  feeFlat?: number;
  feePercent?: number;
};

export type IssueFundingAccountsInput = {
  externalRef: string;
  firstName: string;
  middleName?: string;
  lastName: string;
  phone: string;
  email: string;
  bvn: string;
};

export interface WalletFundingChannel {
  readonly name: string;
  issueAccounts(
    input: IssueFundingAccountsInput,
  ): Promise<{ accounts: IssuedFundingAccount[]; raw: unknown }>;
  listCustomers?(query?: { page?: number; limit?: number }): Promise<unknown>;
  parseListedAccounts?(raw: unknown): IssuedFundingAccount[];
  fundingHistory?(query?: {
    page?: number;
    limit?: number;
    external_ref?: string;
  }): Promise<unknown>;
  registerWebhook?(httpsUrl: string): Promise<unknown>;
  /** Raw merchant profile; must include the merchant email. */
  merchantIdentity?(): Promise<unknown>;
  verifyIncomingSignature?(rawBody: string, signature?: string): boolean;
}
