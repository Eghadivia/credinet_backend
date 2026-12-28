import { Module } from '@nestjs/common';
import { AirtimeService } from './airtime.service';
import { AirtimeController } from './airtime.controller';
import { JwtService } from '@nestjs/jwt';
import { AuthModule } from 'src/auth/auth.module';
import { PaymentsModule } from 'src/payments/payments.module';

@Module({
  imports: [AuthModule, PaymentsModule],
  controllers: [AirtimeController],
  providers: [AirtimeService, JwtService],
})
export class AirtimeModule {}
