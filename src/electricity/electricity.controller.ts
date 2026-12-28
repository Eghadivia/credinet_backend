import {
  Body,
  Controller,
  Get,
  Header,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ElectricityService } from './electricity.service';
import { filterCatalogBySearch } from 'src/integrations/catalog-search.util';
import { ProviderResolverService } from 'src/integrations/provider-resolver.service';
import { VtuGateProvider } from 'src/integrations/vtugate.provider';
import { JwtAuthGuard } from 'src/guard/jwt-auth.guard';
import {
  CreateElectricityDto,
  ValidateElectricityDto,
} from './dto/electricity.dto';
import {
  ApiBearerAuth,
  ApiBody,
  ApiCookieAuth,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';

@ApiTags('Electricity')
@Controller('electricity')
export class ElectricityController {
  constructor(
    private readonly electricityService: ElectricityService,
    private readonly providerResolver: ProviderResolverService,
    private readonly vtuGateProvider: VtuGateProvider,
  ) {}

  @Get('billers')
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate')
  @ApiOperation({ summary: 'List electricity distribution companies' })
  @ApiQuery({
    name: 'search',
    required: false,
    description: 'Filter billers by name or service type',
    example: 'ikeja',
  })
  async getBillers(@Query('search') search?: string) {
    const activeProvider = await this.providerResolver.getActiveProviderName();
    console.log('[ELECTRICITY] getBillers called', { activeProvider, search });

    // Prevent live from serving a stale VTUGate disco catalog.
    if (activeProvider === 'VTUGATE') {
      this.vtuGateProvider.clearServicesCache();
    }

    const provider = await this.providerResolver.getProvider();
    const raw = await provider.getElectricityServices();
    const result = filterCatalogBySearch(raw, search, [
      'name',
      'serviceType',
      'service_type',
      'billerId',
      'productId',
      'service_id',
    ]);
    console.log('[ELECTRICITY] getBillers result:', {
      activeProvider,
      search,
      status: (result as { status?: unknown })?.status,
      count: Array.isArray((result as { data?: unknown })?.data)
        ? (result as { data: unknown[] }).data.length
        : undefined,
      first: Array.isArray((result as { data?: unknown })?.data)
        ? (result as { data: unknown[] }).data[0]
        : undefined,
    });

    if (result && typeof result === 'object' && !Array.isArray(result)) {
      return {
        ...(result as Record<string, unknown>),
        activeProvider,
      };
    }
    return result;
  }

  @Post('validate')
  @ApiOperation({ summary: 'Validate electricity meter number' })
  @ApiBody({ type: ValidateElectricityDto })
  async validate(@Body() dto: ValidateElectricityDto) {
    console.log('[ELECTRICITY] validate called', dto);
    const result = await this.electricityService.validateMeter(dto);
    console.log('[ELECTRICITY] validate result:', result);
    return result;
  }

  @UseGuards(JwtAuthGuard)
  @Post()
  @ApiBearerAuth('JWT-auth')
  @ApiCookieAuth('accessToken')
  @ApiOperation({ summary: 'Initiate electricity bill payment' })
  @ApiBody({ type: CreateElectricityDto })
  async purchase(@Body() dto: CreateElectricityDto, @Req() req: any) {
    return this.electricityService.create(dto, req.user.id);
  }
}
