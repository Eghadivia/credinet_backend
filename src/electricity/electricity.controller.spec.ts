import { Test, TestingModule } from '@nestjs/testing';
import { ProviderResolverService } from 'src/integrations/provider-resolver.service';
import { VtuGateProvider } from 'src/integrations/vtugate.provider';
import { stub } from 'src/testing/provider-stub';
import { ElectricityController } from './electricity.controller';
import { ElectricityService } from './electricity.service';

describe('ElectricityController', () => {
  let controller: ElectricityController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [ElectricityController],
      providers: [
        stub(ElectricityService),
        stub(ProviderResolverService),
        stub(VtuGateProvider),
      ],
    }).compile();

    controller = module.get<ElectricityController>(ElectricityController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });
});
