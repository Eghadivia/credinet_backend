import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ServiceType } from '@prisma/client';
import { filterCatalogBySearch } from 'src/integrations/catalog-search.util';
import { asRecordArray } from 'src/integrations/vtugate-response.util';
import { ProviderResolverService } from 'src/integrations/provider-resolver.service';
import { FulfillmentService } from 'src/payments/fulfillment.service';
import { PricingMarkupService } from 'src/pricing/pricing-markup.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { readProviderCatalogPrice } from 'src/pricing/vtugate-sale-pricing';
import { CreateEducationDto } from './dto/education.dto';

@Injectable()
export class EducationService {
  constructor(
    private prisma: PrismaService,
    private providerResolver: ProviderResolverService,
    private fulfillment: FulfillmentService,
    private pricingMarkup: PricingMarkupService,
  ) {}

  private async assertVtuGate() {
    const active = await this.providerResolver.getActiveProviderName();
    if (active !== 'VTUGATE') {
      throw new ServiceUnavailableException(
        'Education pins are only available when VTUGate is the active provider',
      );
    }
  }

  async listServices(search?: string) {
    await this.assertVtuGate();
    const provider = await this.providerResolver.getProvider();
    const result = await provider.getEducationServices();
    return filterCatalogBySearch(result, search, [
      'name',
      'provider',
      'networkName',
      'network_name',
      'serviceId',
      'service_id',
      'productCode',
      'product_code',
      'eduType',
    ]);
  }

  /** Markup slug for an education service. Catalog and checkout both use it. */
  private async markupProviderName(serviceId: string): Promise<string> {
    const provider = await this.providerResolver.getProvider();
    const services = await provider.getEducationServices();
    const match = asRecordArray(services).find((row) => {
      const id = String(row.serviceId ?? row.service_id ?? '');
      return id === String(serviceId);
    });
    return String(
      match?.provider ?? match?.name ?? match?.networkName ?? 'education',
    );
  }

  async getPrice(serviceId: string) {
    await this.assertVtuGate();
    const provider = await this.providerResolver.getProvider();
    const result = await provider.getEducationPrice({ service_id: serviceId });
    const providerName = await this.markupProviderName(serviceId);
    return this.pricingMarkup.applyToCatalog(
      ServiceType.EDUCATION,
      providerName,
      result,
    );
  }

  /**
   * Unit price from VTUGATE × quantity. amount = base total,
   * resale_price = customer total.
   */
  private async resalePricing(dto: CreateEducationDto) {
    const provider = await this.providerResolver.getProvider();
    const result = (await provider.getEducationPrice({
      service_id: dto.serviceId,
    })) as { data?: unknown };
    const row = asRecordArray(result?.data)[0];
    const { price, faceValue } = row
      ? readProviderCatalogPrice(row)
      : { price: null, faceValue: null };
    return this.pricingMarkup.confirmResaleCharge(
      ServiceType.EDUCATION,
      await this.markupProviderName(String(dto.serviceId)),
      price !== null && price > 0 ? { price, faceValue } : null,
      dto.amount,
      Number(dto.quantity),
    );
  }

  async create(dto: CreateEducationDto, userId: string) {
    await this.assertVtuGate();

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new BadRequestException('User not found');
    }

    if (!dto.serviceId || !dto.productCode || !dto.phone) {
      throw new BadRequestException(
        'serviceId, productCode and phone are required',
      );
    }

    if (Number(dto.quantity) < 1) {
      throw new BadRequestException('quantity must be at least 1');
    }

    if (Number(dto.amount) < 50) {
      throw new BadRequestException('Minimum education payment amount is ₦50');
    }

    const pricing = await this.resalePricing(dto);
    const reference = `edu_${Date.now()}`;

    const tx = await this.prisma.transaction.create({
      data: {
        userId,
        type: 'EDUCATION',
        provider: dto.provider || dto.productCode,
        phone: dto.phone,
        amount: pricing.amount,
        providerAmount: pricing.providerAmount,
        faceValue: pricing.faceValue,
        markupPercent: pricing.markupPercent,
        planId: dto.productCode,
        serviceId: String(dto.serviceId),
        quantity: Number(dto.quantity),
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
