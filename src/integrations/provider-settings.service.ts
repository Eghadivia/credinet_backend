import { Injectable } from '@nestjs/common';
import { UtilityProviderType } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { logProviderSwitch } from './provider-log.util';
import { UtilityProviderName } from './utility-provider.interface';
import { VtuGateProvider } from './vtugate.provider';

const SETTINGS_ID = 'default';

@Injectable()
export class ProviderSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly vtuGateProvider: VtuGateProvider,
  ) {}

  async getActiveProvider(): Promise<UtilityProviderName> {
    const row = await this.ensureSettings();
    return row.activeProvider as UtilityProviderName;
  }

  async setActiveProvider(provider: UtilityProviderName) {
    const previous = await this.getActiveProvider();
    const row = await this.prisma.providerSetting.upsert({
      where: { id: SETTINGS_ID },
      create: {
        id: SETTINGS_ID,
        activeProvider: provider as UtilityProviderType,
      },
      update: {
        activeProvider: provider as UtilityProviderType,
      },
    });

    const next = row.activeProvider as UtilityProviderName;
    // Always clear VTUGate catalog cache on save so admin can force a fresh list.
    this.vtuGateProvider.clearServicesCache();
    if (previous !== next) {
      logProviderSwitch(previous, next);
    }

    return {
      provider: next,
      updatedAt: row.updatedAt,
    };
  }

  private async ensureSettings() {
    return await this.prisma.providerSetting.upsert({
      where: { id: SETTINGS_ID },
      create: {
        id: SETTINGS_ID,
        activeProvider: UtilityProviderType.TOPUPBOX,
      },
      update: {},
    });
  }
}
