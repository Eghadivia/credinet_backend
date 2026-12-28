import {
  BadRequestException,
  Controller,
  Get,
  ParseEnumPipe,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { ServiceType } from '@prisma/client';
import { PricingMarkupService } from './pricing-markup.service';

@ApiTags('Pricing')
@Controller('pricing')
export class PricingController {
  constructor(private readonly pricingMarkup: PricingMarkupService) {}

  @Get('markup')
  @ApiOperation({
    summary: 'Get admin markup percent for a service type + provider',
  })
  @ApiQuery({ name: 'serviceType', enum: ServiceType, example: 'DATA' })
  @ApiQuery({ name: 'provider', required: true, example: 'mtn' })
  async getMarkup(
    @Query('serviceType', new ParseEnumPipe(ServiceType))
    serviceType: ServiceType,
    @Query('provider') provider?: string,
  ) {
    if (!provider?.trim()) {
      throw new BadRequestException('provider is required');
    }

    const markupPercent = await this.pricingMarkup.getMarkupPercent(
      serviceType,
      provider,
    );

    return {
      serviceType,
      provider: provider.trim(),
      markupPercent,
    };
  }
}
