import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { VtuGateProvider } from 'src/integrations/vtugate.provider';
import {
  IssueFundingAccountsInput,
  WalletFundingChannel,
} from './wallet-funding.types';
import { parseVirtualAccounts } from './parse-funding-fee';

@Injectable()
export class VtuGateVirtualAccountChannel implements WalletFundingChannel {
  readonly name = 'vtugate-virtual-account';

  constructor(
    private vtugate: VtuGateProvider,
    private config: ConfigService,
  ) {}

  async issueAccounts(input: IssueFundingAccountsInput) {
    const raw = await this.vtugate.requestVirtualAccount({
      external_ref: input.externalRef,
      firstname: input.firstName,
      middlename: input.middleName || '',
      lastname: input.lastName,
      phone: input.phone,
      email: input.email,
      bvn: input.bvn,
    });
    return { accounts: parseVirtualAccounts(raw), raw };
  }

  listCustomers(query?: { page?: number; limit?: number }) {
    return this.vtugate.listCustomers(query);
  }

  parseListedAccounts(raw: unknown) {
    return parseVirtualAccounts(raw);
  }

  fundingHistory(query?: {
    page?: number;
    limit?: number;
    external_ref?: string;
  }) {
    return this.vtugate.customerFundingHistory(query);
  }

  merchantIdentity() {
    return this.vtugate.accountDetails();
  }

  registerWebhook(httpsUrl: string) {
    return this.vtugate.setWebhookUrl(httpsUrl);
  }

  verifyIncomingSignature(rawBody: string, signature?: string) {
    const secret = this.config.get<string>('VTUGATE_API_KEY') || '';
    if (!secret || !signature) {
      return false;
    }
    const expectedHex = crypto
      .createHmac('sha256', secret)
      .update(rawBody, 'utf8')
      .digest('hex');
    const incoming = String(signature)
      .trim()
      .replace(/^sha256=/i, '')
      .toLowerCase();
    const expected = expectedHex.toLowerCase();
    try {
      const a = Buffer.from(expected, 'hex');
      const b = Buffer.from(incoming, 'hex');
      if (a.length !== b.length || a.length === 0) {
        return incoming === expected;
      }
      return crypto.timingSafeEqual(a, b);
    } catch {
      return incoming === expected;
    }
  }
}
