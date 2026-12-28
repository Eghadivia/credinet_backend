import { Module, forwardRef } from '@nestjs/common';
import { PaymentsModule } from 'src/payments/payments.module';
import { WalletController } from './wallet.controller';
import { WalletService } from './wallet.service';
import { VtuGateWebhookController } from './vtugate-webhook.controller';
import { VtuGateVirtualAccountChannel } from './funding/vtugate-virtual-account.channel';
import { WALLET_FUNDING_CHANNEL } from './funding/wallet-funding.types';
import { FundingEnvironmentService } from './funding/funding-environment.service';

@Module({
  imports: [forwardRef(() => PaymentsModule)],
  controllers: [WalletController, VtuGateWebhookController],
  providers: [
    VtuGateVirtualAccountChannel,
    {
      provide: WALLET_FUNDING_CHANNEL,
      useExisting: VtuGateVirtualAccountChannel,
    },
    FundingEnvironmentService,
    WalletService,
  ],
  exports: [WalletService, WALLET_FUNDING_CHANNEL, FundingEnvironmentService],
})
export class WalletModule {}
