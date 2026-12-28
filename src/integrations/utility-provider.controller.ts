import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ProviderSettingsService } from './provider-settings.service';

@ApiTags('Utility Provider')
@Controller('utility-provider')
export class UtilityProviderController {
  constructor(private readonly providerSettings: ProviderSettingsService) {}

  @Get('active')
  @ApiOperation({
    summary: 'Get the currently active VTU provider (TOPUPBOX or VTUGATE)',
  })
  async getActive() {
    const provider = await this.providerSettings.getActiveProvider();
    return {
      success: true,
      provider,
      educationAvailable: provider === 'VTUGATE',
    };
  }
}
