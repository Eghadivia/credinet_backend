import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import {
  AdminController,
  AdminInvitationAcceptController,
} from './admin.controller';
import { AdminService } from './admin.service';
import { AdminWalletFundingController } from './admin-wallet-funding.controller';
import { AdminPricingService } from './admin-pricing.service';
import { AdminProfitService } from './admin-profit.service';
import { AdminInvitationService } from './admin-invitation.service';
import { IntegrationsModule } from 'src/integrations/integrations.module';
import { WalletModule } from 'src/wallet/wallet.module';
import { MailModule } from 'src/mail/mail.module';
import { AuthModule } from 'src/auth/auth.module';

@Module({
  imports: [
    ConfigModule,
    IntegrationsModule,
    WalletModule,
    MailModule,
    AuthModule,
  ],
  controllers: [
    AdminController,
    AdminInvitationAcceptController,
    AdminWalletFundingController,
  ],
  providers: [
    AdminService,
    AdminPricingService,
    AdminProfitService,
    AdminInvitationService,
  ],
})
export class AdminModule {}
