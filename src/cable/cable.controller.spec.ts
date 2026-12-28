import { Test, TestingModule } from '@nestjs/testing';
import { ProviderResolverService } from 'src/integrations/provider-resolver.service';
import { stub } from 'src/testing/provider-stub';
import { CableController } from './cable.controller';
import { CableService } from './cable.service';

describe('CableController', () => {
  let controller: CableController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [CableController],
      providers: [stub(CableService), stub(ProviderResolverService)],
    }).compile();

    controller = module.get<CableController>(CableController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });
});
