import { Test, TestingModule } from '@nestjs/testing';
import { PurchasePaymentCollector } from 'src/payments/purchase-payment.collector';
import { PrismaService } from 'src/prisma/prisma.service';
import { stub } from 'src/testing/provider-stub';
import { AirtimeService } from './airtime.service';

describe('AirtimeService', () => {
  let service: AirtimeService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AirtimeService,
        stub(PrismaService),
        stub(PurchasePaymentCollector),
      ],
    }).compile();

    service = module.get<AirtimeService>(AirtimeService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
