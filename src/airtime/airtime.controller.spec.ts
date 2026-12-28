import { Test, TestingModule } from '@nestjs/testing';
import { stub } from 'src/testing/provider-stub';
import { AirtimeController } from './airtime.controller';
import { AirtimeService } from './airtime.service';

describe('AirtimeController', () => {
  let controller: AirtimeController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [AirtimeController],
      providers: [stub(AirtimeService)],
    }).compile();

    controller = module.get<AirtimeController>(AirtimeController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });
});
