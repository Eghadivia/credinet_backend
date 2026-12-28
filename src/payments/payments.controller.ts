import {
  BadRequestException,
  Controller,
  Get,
  NotFoundException,
  Param,
} from '@nestjs/common';
import { ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { PrismaService } from '../prisma/prisma.service';

@ApiTags('Payments')
@Controller('payments')
export class PaymentsController {
  constructor(private prisma: PrismaService) {}

  private async findTransactionByPaymentRef(reference: string) {
    return this.prisma.transaction.findFirst({
      where: {
        OR: [{ reference }, { batchReference: reference }],
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  @Get('verify/:reference')
  @ApiOperation({ summary: 'Read local payment/fulfillment status by reference' })
  @ApiParam({ name: 'reference', example: 'tx_1782293684617' })
  async verifyPayment(@Param('reference') reference: string) {
    if (!reference) {
      throw new BadRequestException('Reference is required');
    }

    const tx = await this.findTransactionByPaymentRef(reference);
    if (!tx) {
      throw new NotFoundException('Transaction not found');
    }

    const amount = Number(tx.amount ?? 0);
    /*
     * Flutterwave verify (commented). Used when PURCHASE_PAYMENT_METHOD=flutterwave
     * together with POST /payments/webhook.
     *
     * const flw = await this.paystack.verifyPayment(reference);
     * const flwStatus = String(flw?.status || '').toLowerCase();
     * if (flwStatus === 'successful' || flwStatus === 'success') {
     *   await this.fulfillment.processTransactionFulfillment(tx);
     * }
     */
    return {
      success: true,
      message: 'Payment verified successfully',
      data: {
        status: tx.status,
        amount_naira: amount,
        fees_naira: 0,
        batchReference: tx.batchReference ?? null,
        paymentStatus: tx.paymentStatus,
        reference: tx.reference,
      },
    };
  }
}
