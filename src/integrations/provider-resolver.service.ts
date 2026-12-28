import { Injectable, OnModuleInit } from '@nestjs/common';
import { logActiveProvider } from './provider-log.util';
import { ProviderSettingsService } from './provider-settings.service';
import { TopupBoxProvider } from './topupbox.provider';
import {
  UtilityProvider,
  UtilityProviderName,
} from './utility-provider.interface';
import { VtuGateProvider } from './vtugate.provider';

@Injectable()
export class ProviderResolverService implements OnModuleInit {
  constructor(
    private readonly settingsService: ProviderSettingsService,
    private readonly topupBoxProvider: TopupBoxProvider,
    private readonly vtuGateProvider: VtuGateProvider,
  ) {}

  async onModuleInit() {
    const provider = await this.settingsService.getActiveProvider();
    console.log('========================================');
    console.log(`[BOOT] Active utility provider: ${provider}`);
    console.log(
      provider === 'TOPUPBOX'
        ? '[BOOT] TopupBox logs enabled — watch for [TOPUPBOX] in this terminal'
        : '[BOOT] VTUGate logs enabled — watch for [VTUGATE] in this terminal',
    );
    console.log('========================================');
  }

  async getActiveProviderName(): Promise<UtilityProviderName> {
    const provider = await this.settingsService.getActiveProvider();
    logActiveProvider(provider);
    return provider;
  }

  async getProvider(): Promise<UtilityProvider> {
    const provider = await this.getActiveProviderName();

    console.log(`\n========== USING PROVIDER: ${provider} ==========`);

    if (provider === 'TOPUPBOX') {
      console.log(
        '[TOPUPBOX] Provider instance selected — API calls will log next',
      );
      return this.topupBoxProvider;
    }

    console.log(
      '[VTUGATE] Provider instance selected — API calls will log next',
    );
    return this.vtuGateProvider;
  }
}
