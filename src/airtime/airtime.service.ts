import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PurchasePaymentCollector } from 'src/payments/purchase-payment.collector';

function normalizePhone(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.startsWith('234') && digits.length >= 12) {
    return digits.slice(3, 13);
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    return digits.slice(1);
  }
  return digits;
}

@Injectable()
export class AirtimeService {
  private readonly logger = new Logger(AirtimeService.name);

  constructor(
    private prisma: PrismaService,
    private purchasePayment: PurchasePaymentCollector,
  ) {}

  async create(dto: any, userId: string) {
    if (!dto?.provider || !dto?.phone || !dto?.amount) {
      throw new BadRequestException('Provider, phone, and amount are required');
    }

    const amount = Number(dto.amount);
    if (isNaN(amount) || amount < 50) {
      throw new BadRequestException('Minimum airtime payment amount is ₦50');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    const reference = `tx_${Date.now()}`;
    const tx = await this.prisma.transaction.create({
      data: {
        userId,
        type: 'AIRTIME',
        provider: dto.provider,
        phone: dto.phone,
        amount,
        planId: dto.planId,
        reference,
        status: 'PENDING',
        paymentStatus: 'PENDING',
      },
    });

    try {
      /*
       * Flutterwave (commented — default is CrediNet wallet).
       * Re-enable: PURCHASE_PAYMENT_METHOD=flutterwave
       *
       * const payment = await this.paystack.initializePayment({
       *   email: user.email,
       *   amount,
       *   reference: tx.reference,
       *   name: `${user.firstName} ${user.lastName}`,
       *   phone: user.phone,
       *   redirectUrl: dto.callbackUrl,
       * });
       * return {
       *   paymentUrl: payment.authorization_url || payment.link,
       *   reference: tx.reference,
       *   authorization_url: payment.authorization_url || payment.link,
       * };
       */
      return await this.purchasePayment.collectAndFulfill({
        tx,
        user,
        amount,
        redirectUrl: dto.callbackUrl,
      });
    } catch (error: any) {
      this.logger.error(
        `Failed to fulfill airtime for user ${userId}: ${error?.message || error}`,
        error?.stack,
      );
      if (error?.getStatus?.() === 400) {
        throw error;
      }
      const message =
        error?.response?.data?.message ||
        error?.message ||
        'Purchase failed. Please try again.';
      throw new BadRequestException(message);
    }
  }

  async createBulk(dto: any, userId: string) {
    if (!dto?.provider || !Array.isArray(dto?.phones) || !dto?.amount) {
      throw new BadRequestException(
        'Provider, phones array, and amount are required',
      );
    }

    const amountPerPhone = Number(dto.amount);
    if (isNaN(amountPerPhone) || amountPerPhone < 50) {
      throw new BadRequestException('Minimum airtime payment amount is ₦50');
    }

    const uniquePhones = [...new Set(
      (dto.phones as string[])
        .map((p) => normalizePhone(p))
        .filter((p) => p.length >= 10),
    )];

    if (!uniquePhones.length) {
      throw new BadRequestException(
        'At least one valid phone number is required',
      );
    }
    if (uniquePhones.length > 50) {
      throw new BadRequestException(
        'Maximum 50 phone numbers allowed per bulk purchase',
      );
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    const batchReference = `tx_${Date.now()}`;
    const totalAmount = amountPerPhone * uniquePhones.length;

    await this.prisma.transaction.createMany({
      data: uniquePhones.map((phone, index) => ({
        userId,
        type: 'AIRTIME' as const,
        provider: dto.provider,
        phone,
        amount: amountPerPhone,
        planId: dto.planId ?? null,
        reference:
          index === 0 ? batchReference : `${batchReference}_${index}`,
        batchReference,
        quantity: uniquePhones.length,
        status: 'PENDING' as const,
        paymentStatus: 'PENDING' as const,
      })),
    });

    const anchor = await this.prisma.transaction.findFirst({
      where: { batchReference, reference: batchReference },
    });

    try {
      if (!anchor) {
        throw new BadRequestException('Failed to create bulk purchase');
      }
      /*
       * Flutterwave bulk (commented):
       * const payment = await this.paystack.initializePayment({
       *   email: user.email,
       *   amount: totalAmount,
       *   reference: batchReference,
       *   name: `${user.firstName} ${user.lastName}`,
       *   phone: user.phone,
       *   redirectUrl: dto.callbackUrl,
       * });
       * return { paymentUrl: payment.authorization_url || payment.link, ... };
       */
      const collected = await this.purchasePayment.collectAndFulfill({
        tx: anchor,
        user,
        amount: totalAmount,
        redirectUrl: dto.callbackUrl,
      });
      return {
        ...collected,
        message:
          collected.mode === 'redirect'
            ? collected.message
            : 'Bulk airtime purchase submitted',
        batchReference,
        phoneCount: uniquePhones.length,
        amountPerPhone,
        totalAmount,
      };
    } catch (error: any) {
      this.logger.error(
        `Failed to fulfill bulk airtime for user ${userId}: ${error?.message || error}`,
        error?.stack,
      );
      if (error?.getStatus?.() === 400) {
        throw error;
      }
      const message =
        error?.response?.data?.message ||
        error?.message ||
        'Purchase failed. Please try again.';
      throw new BadRequestException(message);
    }
  }
}
