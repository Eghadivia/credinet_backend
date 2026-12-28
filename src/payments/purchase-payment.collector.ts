import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { PaystackService } from 'src/paystack/paystack.service';
import { FulfillmentService } from './fulfillment.service';
import { getPurchasePaymentMethod } from './purchase-payment.types';

/**
 * Collects payment for a utility purchase.
 *
 * Default: CrediNet wallet debit (provider-independent ledger).
 * Optional: Flutterwave checkout via PaystackService (FLW v3).
 *
 * Switch with PURCHASE_PAYMENT_METHOD=wallet|flutterwave
 *
 * VTUGate is not a purchase collector. It only funds the wallet (VA + webhook).
 */
@Injectable()
export class PurchasePaymentCollector {
  private readonly logger = new Logger(PurchasePaymentCollector.name);

  constructor(
    private fulfillment: FulfillmentService,
    private paystack: PaystackService,
    private prisma: PrismaService,
  ) {}

  async collectAndFulfill(params: {
    tx: any;
    user: {
      email: string;
      firstName?: string | null;
      lastName?: string | null;
      phone?: string | null;
    };
    amount?: number;
    redirectUrl?: string;
  }) {
    const method = getPurchasePaymentMethod();
    const amount = Number(params.amount ?? params.tx.amount);

    if (method === 'flutterwave') {
      return this.collectViaFlutterwave({
        tx: params.tx,
        user: params.user,
        amount,
        redirectUrl: params.redirectUrl,
      });
    }

    await this.fulfillment.debitWalletForTransaction(params.tx, amount);
    const paid = await this.prisma.transaction.findUnique({
      where: { id: params.tx.id },
    });
    await this.fulfillment.processTransactionFulfillment(paid);
    const updated = await this.prisma.transaction.findUnique({
      where: { id: params.tx.id },
    });
    return {
      mode: 'wallet' as const,
      message: 'Purchase submitted',
      reference: params.tx.reference,
      status: updated?.status,
    };
  }

  /**
   * Flutterwave hosted checkout. Fulfillment runs from
   * POST /payments/webhook after FLW confirms the charge.
   *
   * Original airtime/data create() used this inline:
   *
   *   const payment = await this.paystack.initializePayment({
   *     email: user.email,
   *     amount,
   *     reference: tx.reference,
   *     name: `${user.firstName} ${user.lastName}`,
   *     phone: user.phone,
   *     redirectUrl: dto.callbackUrl,
   *   });
   *   return {
   *     paymentUrl: payment.authorization_url || payment.link,
   *     reference: tx.reference,
   *     authorization_url: payment.authorization_url || payment.link,
   *   };
   */
  private async collectViaFlutterwave(params: {
    tx: any;
    user: {
      email: string;
      firstName?: string | null;
      lastName?: string | null;
      phone?: string | null;
    };
    amount: number;
    redirectUrl?: string;
  }) {
    this.logger.log(
      `Collecting ${params.tx.type} ${params.tx.reference} via Flutterwave`,
    );
    const payment = await this.paystack.initializePayment({
      email: params.user.email,
      amount: params.amount,
      reference: params.tx.reference,
      name: `${params.user.firstName || ''} ${params.user.lastName || ''}`.trim(),
      phone: params.user.phone || undefined,
      redirectUrl: params.redirectUrl,
    });
    const url = payment.authorization_url || payment.link;
    return {
      mode: 'redirect' as const,
      message: 'Redirect to Flutterwave to complete payment',
      reference: params.tx.reference,
      paymentUrl: url,
      authorization_url: url,
    };
  }
}
