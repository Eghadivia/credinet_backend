import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ProviderResolverService } from 'src/integrations/provider-resolver.service';
import { PurchasePaymentCollector } from 'src/payments/purchase-payment.collector';
import { PricingMarkupService } from 'src/pricing/pricing-markup.service';
import { ServiceType } from '@prisma/client';
import { findCatalogPlan } from 'src/pricing/vtugate-sale-pricing';

@Injectable()
export class DataService {
  constructor(
    private prisma: PrismaService,
    private providerResolver: ProviderResolverService,
    private pricingMarkup: PricingMarkupService,
    private purchasePayment: PurchasePaymentCollector,
  ) {}

  async getDataTypes(provider: string) {
    console.log('[DATA SERVICE] getDataTypes', { provider });
    const utilityProvider = await this.providerResolver.getProvider();
    const result = await utilityProvider.getDataTypes(provider);
    console.log('[DATA SERVICE] getDataTypes result:', result);
    return result;
  }

  async getPlans(provider: string, serviceId?: string) {
    console.log('[DATA SERVICE] getPlans', { provider, serviceId });
    const utilityProvider = await this.providerResolver.getProvider();
    const lookupKey = serviceId?.trim() || provider;
    const result = await utilityProvider.getDataPlans(lookupKey);
    const priced = await this.pricingMarkup.applyToCatalog(
      ServiceType.DATA,
      provider,
      result,
    );
    console.log('[DATA SERVICE] getPlans result:', priced);
    return priced;
  }

  /**
   * VTUGATE only: price the plan from the live catalog (amount = plan price,
   * resale_price = customer price). Other providers keep the client amount.
   */
  private async resalePricing(dto: any) {
    if ((await this.providerResolver.getActiveProviderName()) !== 'VTUGATE') {
      return null;
    }
    const utilityProvider = await this.providerResolver.getProvider();
    const lookupKey = dto.serviceId ? String(dto.serviceId) : dto.provider;
    const catalog = await utilityProvider.getDataPlans(lookupKey);
    return this.pricingMarkup.confirmResaleCharge(
      ServiceType.DATA,
      dto.provider,
      findCatalogPlan(catalog, dto.planId),
      dto.amount,
    );
  }

  async create(dto: any, userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new Error('User not found');
    }

    const pricing = await this.resalePricing(dto);

    const tx = await this.prisma.transaction.create({
      data: {
        userId,
        type: 'DATA',
        provider: dto.provider,
        phone: dto.phone,
        planId: dto.planId,
        serviceId: dto.serviceId ? String(dto.serviceId) : null,
        amount: pricing?.amount ?? dto.amount,
        ...(pricing
          ? {
              providerAmount: pricing.providerAmount,
              faceValue: pricing.faceValue,
              markupPercent: pricing.markupPercent,
            }
          : {}),
        reference: `tx_${Date.now()}`,
        status: 'PENDING',
        paymentStatus: 'PENDING',
      },
    });

    try {
      /*
       * Flutterwave (commented — default is CrediNet wallet).
       * Re-enable: PURCHASE_PAYMENT_METHOD=flutterwave
       *
       * const payment = await this.paystack.initializePayment({
       *   email: user.email,
       *   amount: dto.amount,
       *   reference: tx.reference,
       *   name: `${user.firstName} ${user.lastName}`,
       *   phone: user.phone,
       *   redirectUrl: dto.callbackUrl,
       * });
       * return {
       *   paymentUrl: payment.authorization_url || payment.link,
       *   reference: tx.reference,
       *   authorization_url: payment.authorization_url || payment.link,
       * };
       */
      return await this.purchasePayment.collectAndFulfill({
        tx,
        user,
        amount: Number(tx.amount),
        redirectUrl: dto.callbackUrl,
      });
    } catch (error: any) {
      if (error?.getStatus?.() === 400) {
        throw error;
      }
      throw error;
    }
  }
}
