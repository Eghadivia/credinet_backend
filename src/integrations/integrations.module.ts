import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ProviderResolverService } from './provider-resolver.service';
import { ProviderSettingsService } from './provider-settings.service';
import { TopupBoxProvider } from './topupbox.provider';
import { VtuGateProvider } from './vtugate.provider';
import { UtilityProviderController } from './utility-provider.controller';

@Global()
@Module({
  imports: [ConfigModule],
  controllers: [UtilityProviderController],
  providers: [
    TopupBoxProvider,
    VtuGateProvider,
    ProviderSettingsService,
    ProviderResolverService,
  ],
  exports: [
    TopupBoxProvider,
    VtuGateProvider,
    ProviderSettingsService,
    ProviderResolverService,
  ],
})
export class IntegrationsModule {}
