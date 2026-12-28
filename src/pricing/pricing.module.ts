import { Global, Module } from '@nestjs/common';
import { PricingController } from './pricing.controller';
import { PricingMarkupService } from './pricing-markup.service';

@Global()
@Module({
  controllers: [PricingController],
  providers: [PricingMarkupService],
  exports: [PricingMarkupService],
})
export class PricingModule {}
