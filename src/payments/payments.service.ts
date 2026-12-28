import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { writeTxStatus } from 'src/transactions/write-tx-status';
import { FulfillmentService } from './fulfillment.service';

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private prisma: PrismaService,
    private fulfillment: FulfillmentService,
  ) {}

  @Cron(CronExpression.EVERY_5_MINUTES)
  async handleCronJobs() {
    await this.retryTransactions();
    await this.expireStalePendingTransactions();
    await this.fulfillment.reconcileOpenProviderPurchases();
  }

  async expireStalePendingTransactions() {
    const timeoutThreshold = new Date(Date.now() - 60 * 60 * 1000);

    const staleTxs = await this.prisma.transaction.findMany({
      where: {
        status: { in: ['INITIATED', 'PENDING'] },
        paymentStatus: 'PENDING',
        createdAt: { lt: timeoutThreshold },
      },
      take: 50,
    });

    if (staleTxs.length === 0) {
      return;
    }

    for (const tx of staleTxs) {
      try {
        await writeTxStatus(this.prisma, {
          where: { id: tx.id },
          data: {
            status: 'EXPIRED',
            failureReason: 'Payment session expired',
          },
        });
      } catch (err) {
        console.error('[PAYMENTS][CRON] Error expiring stale transaction', {
          reference: tx.reference,
          error: err instanceof Error ? err.message : err,
        });
      }
    }
  }

  async retryTransactions() {
    const txs = await this.prisma.transaction.findMany({
      where: { status: 'RETRY' },
    });

    for (const tx of txs) {
      try {
        await this.fulfillment.processTransactionFulfillment(tx);
      } catch {
        // Provider errors are logged in the provider layer
      }
    }
  }
}
