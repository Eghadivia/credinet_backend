import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { ServiceType } from '@prisma/client';
import { buildProfitSnapshot, type ProfitSnapshot } from './profit-snapshot';
import {
  computeFinalPrice,
  parseMarkupPercent,
  providersMatch,
  withCustomerPrices,
} from './pricing-markup.util';
import {
  matchesQuotedPrice,
  quoteResalePurchase,
  VTUGATE_RESALE_SERVICES,
  type ResalePurchaseQuote,
} from './vtugate-sale-pricing';

function isResaleService(serviceType: ServiceType): boolean {
  return (VTUGATE_RESALE_SERVICES as readonly string[]).includes(serviceType);
}

@Injectable()
export class PricingMarkupService {
  constructor(private readonly prisma: PrismaService) {}

  async getMarkupPercent(
    serviceType: ServiceType,
    provider: string,
  ): Promise<number> {
    if (!provider?.trim()) {
      return 0;
    }

    const rows = await this.prisma.pricingMarkup.findMany({
      where: { serviceType },
      select: { provider: true, markupPercent: true },
    });

    const match = rows.find((row) => providersMatch(row.provider, provider));
    return parseMarkupPercent(match?.markupPercent);
  }

  async toCustomerAmount(
    serviceType: ServiceType,
    provider: string,
    baseAmount: number,
  ): Promise<number> {
    const percent = await this.getMarkupPercent(serviceType, provider);
    return computeFinalPrice(baseAmount, percent) ?? baseAmount;
  }

  async applyToCatalog(
    serviceType: ServiceType,
    provider: string,
    catalog: unknown,
  ): Promise<unknown> {
    const percent = await this.getMarkupPercent(serviceType, provider);
    return withCustomerPrices(catalog, percent, {
      faceValueAtZeroMarkup: isResaleService(serviceType),
    });
  }

  /**
   * Server-side price for a data, cable, or education order, from the raw
   * VTUGATE catalog `price` and `face_value`. Same rule as the catalog shown
   * to the customer, so the charge, the stored transaction, and the
   * VTUGATE `resale_price` all use one number.
   */
  async quoteResale(
    serviceType: ServiceType,
    provider: string,
    plan: {
      price: number;
      faceValue?: number | null;
      quantity?: number | null;
    },
  ): Promise<ResalePurchaseQuote> {
    const percent = await this.getMarkupPercent(serviceType, provider);
    return quoteResalePurchase({ ...plan, markupPercent: percent });
  }

  /**
   * Price check at checkout for data, cable, and education on VTUGATE.
   * `plan` is the raw catalog row found server-side (null if not found).
   * The client amount must equal the server quote; markup is never applied
   * to a client amount, so it cannot be applied twice.
   * Returns the charge plus the transaction fields that fulfillment reads.
   */
  async confirmResaleCharge(
    serviceType: ServiceType,
    provider: string,
    plan: { price: number; faceValue?: number | null } | null,
    requestedAmount: unknown,
    quantity?: number | null,
  ): Promise<{
    amount: number;
    providerAmount: number;
    faceValue: number | null;
    markupPercent: number;
  }> {
    if (!plan) {
      throw new BadRequestException(
        'Could not confirm the current price for this plan. Please refresh and try again.',
      );
    }
    const quote = await this.quoteResale(serviceType, provider, {
      ...plan,
      quantity,
    });
    if (!matchesQuotedPrice(requestedAmount, quote)) {
      console.warn('[PRICING] resale price mismatch', {
        serviceType,
        provider,
        requestedAmount,
        quotedCustomerPrice: quote.customerPrice,
      });
      throw new BadRequestException(
        'The price for this plan has changed. Please refresh and try again.',
      );
    }
    return {
      amount: quote.customerPrice,
      providerAmount: quote.basePrice,
      faceValue: quote.faceValue,
      markupPercent: quote.markupPercent,
    };
  }

  /**
   * Customer amount includes admin markup. The provider is paid the base.
   * The same split is stored on the transaction when the purchase succeeds.
   */
  async quotePurchase(
    serviceType: ServiceType,
    provider: string,
    customerAmount: number,
  ): Promise<ProfitSnapshot> {
    const percent = await this.getMarkupPercent(serviceType, provider);
    return buildProfitSnapshot(customerAmount, percent);
  }

  async toFulfillmentAmount(
    serviceType: ServiceType,
    provider: string,
    customerAmount: number,
  ): Promise<number> {
    const quote = await this.quotePurchase(
      serviceType,
      provider,
      customerAmount,
    );
    return quote.providerAmount;
  }
}
