import { Test, TestingModule } from '@nestjs/testing';
import { ProviderResolverService } from 'src/integrations/provider-resolver.service';
import { FulfillmentService } from 'src/payments/fulfillment.service';
import { PricingMarkupService } from 'src/pricing/pricing-markup.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { stub } from 'src/testing/provider-stub';
import { CableService } from './cable.service';

describe('CableService', () => {
  let service: CableService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CableService,
        stub(PrismaService),
        stub(FulfillmentService),
        stub(ProviderResolverService),
        stub(PricingMarkupService),
      ],
    }).compile();

    service = module.get<CableService>(CableService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
