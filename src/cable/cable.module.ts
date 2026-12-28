import { Module } from '@nestjs/common';
import { CableService } from './cable.service';
import { CableController } from './cable.controller';
import { PaymentsModule } from 'src/payments/payments.module';

@Module({
  imports: [PaymentsModule],
  controllers: [CableController],
  providers: [CableService],
})
export class CableModule {}
