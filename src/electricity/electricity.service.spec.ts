import { Test, TestingModule } from '@nestjs/testing';
import { ProviderResolverService } from 'src/integrations/provider-resolver.service';
import { FulfillmentService } from 'src/payments/fulfillment.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { stub } from 'src/testing/provider-stub';
import { ElectricityService } from './electricity.service';

describe('ElectricityService', () => {
  let service: ElectricityService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ElectricityService,
        stub(PrismaService),
        stub(ProviderResolverService),
        stub(FulfillmentService),
      ],
    }).compile();

    service = module.get<ElectricityService>(ElectricityService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
