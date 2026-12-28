import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './auth/auth.module';
import { AirtimeModule } from './airtime/airtime.module';
import { DataModule } from './data/data.module';
import { PaymentsModule } from './payments/payments.module';
import { ConfigModule } from '@nestjs/config';
import { WalletModule } from './wallet/wallet.module';
import { ScheduleModule } from '@nestjs/schedule';
import { TransactionsModule } from './transactions/transactions.module';
import { ElectricityModule } from './electricity/electricity.module';
import { CableModule } from './cable/cable.module';
import { EducationModule } from './education/education.module';
import { AdminModule } from './admin/admin.module';
import { PricingModule } from './pricing/pricing.module';
import { IntegrationsModule } from './integrations/integrations.module';
import { CloudinaryModule } from './cloudinary/cloudinary.module';
import { PaystackModule } from './paystack/paystack.module';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    ConfigModule.forRoot({
      isGlobal: true,
    }),
    IntegrationsModule,
    PrismaModule,
    AuthModule,
    PaystackModule,
    AirtimeModule,
    DataModule,
    PaymentsModule,
    WalletModule,
    TransactionsModule,
    ElectricityModule,
    CableModule,
    EducationModule,
    AdminModule,
    PricingModule,
    CloudinaryModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
