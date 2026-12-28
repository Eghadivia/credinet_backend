import { Test, TestingModule } from '@nestjs/testing';
import { ProviderResolverService } from 'src/integrations/provider-resolver.service';
import { PurchasePaymentCollector } from 'src/payments/purchase-payment.collector';
import { PricingMarkupService } from 'src/pricing/pricing-markup.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { stub } from 'src/testing/provider-stub';
import { DataService } from './data.service';

describe('DataService', () => {
  let service: DataService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DataService,
        stub(PrismaService),
        stub(ProviderResolverService),
        stub(PricingMarkupService),
        stub(PurchasePaymentCollector),
      ],
    }).compile();

    service = module.get<DataService>(DataService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
