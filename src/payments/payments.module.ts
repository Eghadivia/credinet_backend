import { Module, forwardRef } from '@nestjs/common';
import { PaymentsService } from './payments.service';
import { PaymentsController } from './payments.controller';
import { FulfillmentService } from './fulfillment.service';
import { PurchasePaymentCollector } from './purchase-payment.collector';
import { WalletModule } from 'src/wallet/wallet.module';
import { PaystackModule } from 'src/paystack/paystack.module';
import { FlutterwaveWebhookController } from 'src/paystack/flutterwave-webhook.controller';

@Module({
  imports: [forwardRef(() => WalletModule), PaystackModule],
  controllers: [PaymentsController, FlutterwaveWebhookController],
  providers: [PaymentsService, FulfillmentService, PurchasePaymentCollector],
  exports: [FulfillmentService, PaymentsService, PurchasePaymentCollector],
})
export class PaymentsModule {}
