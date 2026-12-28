import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  UseGuards,
  Req,
} from '@nestjs/common';
import { JwtAuthGuard } from 'src/guard/jwt-auth.guard';
import { ProviderResolverService } from 'src/integrations/provider-resolver.service';
import { CableService } from './cable.service';
import { CreateCableDto, ValidateCableDto } from './dto/cable.dto';
import {
  ApiBearerAuth,
  ApiBody,
  ApiCookieAuth,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';

@ApiTags('Cable')
@Controller('cable')
export class CableController {
  constructor(
    private readonly providerResolver: ProviderResolverService,
    private service: CableService,
  ) {}

  @Get('providers')
  @ApiOperation({
    summary: 'List cable TV providers (VTUGate fetchservices service_type=tv)',
  })
  async getProviders() {
    console.log('[CABLE] getCableProviders called');
    const utilityProvider = await this.providerResolver.getProvider();
    const result = await utilityProvider.getCableProviders();
    console.log('[CABLE] getCableProviders result:', result);
    return result;
  }

  @Get('plans/:provider')
  @ApiOperation({ summary: 'Get cable TV plans for a provider' })
  @ApiParam({ name: 'provider', example: 'dstv' })
  async plans(@Param('provider') provider: string) {
    console.log('[CABLE] getCablePlans called', { provider });
    const result = await this.service.getPlans(provider);
    console.log('[CABLE] getCablePlans result:', result);
    return result;
  }

  @Get('billers/:serviceType')
  @ApiOperation({ summary: 'Get cable TV billers by service type' })
  @ApiParam({ name: 'serviceType', example: 'dstv' })
  async getBillers(@Param('serviceType') serviceType: string) {
    console.log('[CABLE] getCableServices called', { serviceType });
    const result = await this.service.getBillers(serviceType);
    console.log('[CABLE] getCableServices result:', result);
    return result;
  }

  @UseGuards(JwtAuthGuard)
  @Post('validate')
  @ApiBearerAuth('JWT-auth')
  @ApiCookieAuth('accessToken')
  @ApiOperation({ summary: 'Validate cable TV smartcard number' })
  @ApiBody({ type: ValidateCableDto })
  async validate(
    @Body() dto: ValidateCableDto,
    @Req() req: { user: { id: string } },
  ) {
    return this.service.validate(dto, req.user.id);
  }

  @UseGuards(JwtAuthGuard)
  @Post()
  @ApiBearerAuth('JWT-auth')
  @ApiCookieAuth('accessToken')
  @ApiOperation({ summary: 'Initiate cable TV subscription payment' })
  @ApiBody({ type: CreateCableDto })
  create(@Body() dto: CreateCableDto, @Req() req: any) {
    return this.service.create(dto, req.user.id);
  }
}
