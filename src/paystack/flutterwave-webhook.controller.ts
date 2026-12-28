import {
  Controller,
  Headers,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PrismaService } from 'src/prisma/prisma.service';
import { PaystackService } from './paystack.service';
import { FulfillmentService } from 'src/payments/fulfillment.service';
import { getPurchasePaymentMethod } from 'src/payments/purchase-payment.types';

/**
 * Flutterwave v3 webhook. Kept registered so FLW can be re-enabled
 * with PURCHASE_PAYMENT_METHOD=flutterwave without deleting this path.
 *
 * When purchases use the CrediNet wallet, charge.completed events are
 * acknowledged but not fulfilled here.
 */
@ApiTags('Payments')
@Controller('payments')
export class FlutterwaveWebhookController {
  constructor(
    private prisma: PrismaService,
    private paystack: PaystackService,
    private fulfillment: FulfillmentService,
  ) {}

  @Post('webhook')
  @ApiOperation({
    summary: 'Flutterwave webhook (charge.completed)',
  })
  async handle(@Req() req: any, @Headers('verif-hash') verifHash: string) {
    const expected =
      process.env.FLW_WEBHOOK_SECRET || process.env.FLW_SECRET_HASH || '';
    const incoming =
      verifHash ||
      req.headers?.['verif-hash'] ||
      req.headers?.['verif_hash'] ||
      '';

    if (!expected || String(incoming) !== String(expected)) {
      throw new UnauthorizedException('Invalid Flutterwave signature');
    }

    const rawBody = req.body;
    let event: any;
    try {
      if (Buffer.isBuffer(rawBody)) {
        event = JSON.parse(rawBody.toString('utf8'));
      } else if (typeof rawBody === 'string') {
        event = JSON.parse(rawBody);
      } else {
        event = rawBody;
      }
    } catch {
      return { received: true };
    }

    const eventName = String(event?.event || '').toLowerCase();
    const txRef =
      event?.data?.tx_ref || event?.data?.txRef || event?.txRef || '';

    if (getPurchasePaymentMethod() !== 'flutterwave') {
      console.log(
        '[FLW][WEBHOOK] received but PURCHASE_PAYMENT_METHOD is not flutterwave; ignoring fulfill',
        { eventName, txRef },
      );
      return { received: true, ignored: true };
    }

    if (eventName && eventName !== 'charge.completed') {
      return { received: true };
    }

    if (!txRef) {
      return { received: true };
    }

    const verified = await this.paystack.verifyPayment(txRef);
    const status = String(verified?.status || '').toLowerCase();
    if (status !== 'successful' && status !== 'success') {
      console.warn('[FLW][WEBHOOK] verify not successful', { txRef, status });
      return { received: true };
    }

    const tx = await this.prisma.transaction.findFirst({
      where: {
        OR: [{ reference: String(txRef) }, { batchReference: String(txRef) }],
      },
      orderBy: { createdAt: 'asc' },
    });
    if (!tx) {
      return { received: true };
    }

    const flwId = String(verified?.id || event?.data?.id || '');
    if (flwId) {
      await this.prisma.transaction.update({
        where: { id: tx.id },
        data: {
          paymentStatus: 'PAID',
          paystackId: flwId,
        },
      });
    } else {
      await this.prisma.transaction.update({
        where: { id: tx.id },
        data: { paymentStatus: 'PAID' },
      });
    }

    const paid = await this.prisma.transaction.findUnique({
      where: { id: tx.id },
    });
    await this.fulfillment.processTransactionFulfillment(paid);
    return { received: true };
  }
}
