import { BadRequestException, Injectable } from '@nestjs/common';
import { FulfillmentService } from 'src/payments/fulfillment.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { ProviderResolverService } from 'src/integrations/provider-resolver.service';
import { PricingMarkupService } from 'src/pricing/pricing-markup.service';
import { ServiceType } from '@prisma/client';
import { findCatalogPlan } from 'src/pricing/vtugate-sale-pricing';

@Injectable()
export class CableService {
  constructor(
    private prisma: PrismaService,
    private fulfillment: FulfillmentService,
    private providerResolver: ProviderResolverService,
    private pricingMarkup: PricingMarkupService,
  ) {}

  async getPlans(provider: string) {
    const utilityProvider = await this.providerResolver.getProvider();
    const result = await utilityProvider.getCablePlans(provider);
    return this.pricingMarkup.applyToCatalog(
      ServiceType.CABLE,
      provider,
      result,
    );
  }

  async getBillers(serviceType: string) {
    const utilityProvider = await this.providerResolver.getProvider();
    const result = await utilityProvider.getCableServices(serviceType);
    return this.pricingMarkup.applyToCatalog(
      ServiceType.CABLE,
      serviceType,
      result,
    );
  }

  async validate(
    dto: { provider: string; smartcardNumber: string; serviceId?: string },
    userId: string,
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user?.phone) {
      throw new BadRequestException('Registered phone number is required');
    }

    const utilityProvider = await this.providerResolver.getProvider();

    const result = await utilityProvider.verifyCableTv({
      provider: dto.provider,
      smartcard_number: dto.smartcardNumber,
      phone: user.phone,
      service_id: dto.serviceId,
    });

    return this.pricingMarkup.applyToCatalog(
      ServiceType.CABLE,
      dto.provider,
      result,
    );
  }

  /**
   * VTUGATE only: price the bouquet from the live plan list, or from the
   * smartcard validate response when the plan is only offered there.
   */
  private async resalePricing(dto: any, phone: string) {
    if ((await this.providerResolver.getActiveProviderName()) !== 'VTUGATE') {
      return null;
    }
    const utilityProvider = await this.providerResolver.getProvider();
    const lookupKey = dto.serviceId ? String(dto.serviceId) : dto.provider;
    let plan = findCatalogPlan(
      await utilityProvider.getCablePlans(lookupKey),
      dto.productCode,
    );
    if (!plan) {
      const validated = await utilityProvider.verifyCableTv({
        provider: dto.provider,
        smartcard_number: dto.smartcardNumber,
        phone,
        service_id: dto.serviceId,
      });
      plan = findCatalogPlan(
        (validated as { plans?: unknown })?.plans,
        dto.productCode,
      );
    }
    return this.pricingMarkup.confirmResaleCharge(
      ServiceType.CABLE,
      dto.provider,
      plan,
      dto.amount,
    );
  }

  async create(dto: any, userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new BadRequestException('User not found');
    }

    if (!user.phone) {
      throw new BadRequestException('Registered phone number is required');
    }

    if (
      !dto.provider ||
      !dto.smartcardNumber ||
      !dto.productCode ||
      !dto.amount
    ) {
      throw new BadRequestException(
        'provider, smartcardNumber, productCode and amount are required',
      );
    }

    const pricing = await this.resalePricing(dto, user.phone);
    const reference = `tx_${Date.now()}`;

    const tx = await this.prisma.transaction.create({
      data: {
        userId,
        type: 'CABLE',
        provider: dto.provider,
        phone: user.phone,
        smartcard: dto.smartcardNumber,
        planId: dto.productCode,
        serviceId: dto.serviceId ? String(dto.serviceId) : null,
        amount: pricing?.amount ?? dto.amount,
        ...(pricing
          ? {
              providerAmount: pricing.providerAmount,
              faceValue: pricing.faceValue,
              markupPercent: pricing.markupPercent,
            }
          : {}),
        reference,
        status: 'PENDING',
        paymentStatus: 'PENDING',
      },
    });

    try {
      await this.fulfillment.debitWalletForTransaction(tx);
      const paid = await this.prisma.transaction.findUnique({
        where: { id: tx.id },
      });
      await this.fulfillment.processTransactionFulfillment(paid);
    } catch (error: any) {
      if (error?.getStatus?.() === 400) {
        throw error;
      }
      throw error;
    }

    const updated = await this.prisma.transaction.findUnique({
      where: { id: tx.id },
    });

    return {
      message: 'Purchase submitted',
      reference: tx.reference,
      status: updated?.status,
    };
  }
}
