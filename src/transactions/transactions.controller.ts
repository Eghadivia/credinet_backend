import {
  Controller,
  Get,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Param,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { JwtAuthGuard } from 'src/guard/jwt-auth.guard';
import { ReceiptService } from 'src/integrations/recipts.service';
import { resolveDebtDisplayFields } from 'src/integrations/vtugate-response.util';
import { writeTxStatus } from 'src/transactions/write-tx-status';
import { createdAtRange } from 'src/time/lagos-time';
import {
  ApiBearerAuth,
  ApiCookieAuth,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';

// eslint-disable-next-line no-undef
function collectPdfBuffer(doc: NodeJS.ReadableStream): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    if (typeof (doc as any).end === 'function' && !(doc as any).writableEnded) {
      (doc as any).end();
    }
  });
}

export function formatTransaction(tx: any) {
  if (!tx) {
    return tx;
  }

  const status = String(tx.status || '').toUpperCase();
  const isRefunded = status === 'REFUNDED';
  const isRefundPending = status === 'REFUND_PENDING';
  const isFailed = status === 'FAILED';
  const isCancelled = status === 'CANCELLED' || status === 'CANCELED';

  let displayReason = tx.failureReason || '';
  if (displayReason === 'Amount < ₦50') {
    displayReason = '';
  }

  const failureReason =
    isFailed || isRefunded || isRefundPending || isCancelled
      ? displayReason ||
        (isCancelled
          ? 'Payment cancelled by user'
          : isRefunded || isRefundPending
            ? 'Utility provider order failed'
            : 'Transaction processing failed')
      : tx.failureReason || null;

  // Refund status message is ONLY included when payment was debited and refunded or refund is pending
  let refundStatusMessage = '';
  if (isRefunded) {
    refundStatusMessage = 'Payment is refunded';
  } else if (isRefundPending) {
    refundStatusMessage = 'Refund processing';
  }

  const debt = resolveDebtDisplayFields(tx);
  const rawUnits =
    typeof tx.units === 'string' && tx.units.trim() ? tx.units.trim() : null;
  const legacyTokenInUnits =
    rawUnits &&
    (/^TOKEN\b/i.test(rawUnits) || rawUnits.replace(/\D/g, '').length >= 16);
  const resolvedToken =
    typeof tx.token === 'string' && tx.token.trim()
      ? tx.token.trim()
      : legacyTokenInUnits
        ? rawUnits.replace(/^TOKEN\s+/i, '').trim()
        : null;
  const resolvedUnits =
    rawUnits && !legacyTokenInUnits && !/^DEBT\|/i.test(rawUnits)
      ? rawUnits
      : null;

  const customerTx = { ...tx };
  if (legacyTokenInUnits) {
    delete customerTx.units;
  }
  delete customerTx.providerInitialStatus;
  delete customerTx.providerFinalStatus;
  delete customerTx.providerTransactionId;
  delete customerTx.providerCheckedAt;

  return {
    ...customerTx,
    token: resolvedToken,
    ...(resolvedUnits !== null ? { units: resolvedUnits } : {}),
    awaitingProviderFinal: Boolean(tx.awaitingProviderFinal),
    status,
    failureReason,
    refundStatusMessage,
    paymentUsedFor: debt.paymentUsedFor ?? tx.paymentUsedFor ?? null,
    debtBefore: debt.debtBefore,
    debtRemaining: debt.debtRemaining,
    isDebtPayment: debt.isDebtPayment,
  };
}

const LEGACY_PRE_TOKEN_SELECT = {
  id: true,
  userId: true,
  type: true,
  provider: true,
  phone: true,
  amount: true,
  planId: true,
  reference: true,
  status: true,
  paymentStatus: true,
  createdAt: true,
  updatedAt: true,
  paystackId: true,
  meterNumber: true,
  smartcard: true,
  serviceId: true,
  quantity: true,
  units: true,
  serviceAddress: true,
  meterCustomerName: true,
  paymentUsedFor: true,
  debtBefore: true,
  debtRemaining: true,
  batchReference: true,
  failureReason: true,
} as const;

const BASE_TRANSACTION_SELECT = {
  id: true,
  userId: true,
  type: true,
  provider: true,
  phone: true,
  amount: true,
  planId: true,
  reference: true,
  status: true,
  paymentStatus: true,
  createdAt: true,
  updatedAt: true,
  paystackId: true,
  meterNumber: true,
  smartcard: true,
} as const;

function isMissingColumnError(error: any): boolean {
  const prismaCode = error?.code as string | undefined;
  const prismaMessage = String(error?.message ?? error);
  return (
    prismaCode === 'P2022' ||
    /column .* does not exist/i.test(prismaMessage) ||
    /does not exist in the current database/i.test(prismaMessage)
  );
}

@ApiTags('Transactions')
@Controller('transactions')
export class TransactionsController {
  private readonly logger = new Logger(TransactionsController.name);

  constructor(private prisma: PrismaService) {}

  private async findFirstTransactionSafe(args: {
    where: Record<string, unknown>;
    orderBy?: Record<string, unknown>;
  }) {
    try {
      return await this.prisma.transaction.findFirst(args as any);
    } catch (error) {
      if (!isMissingColumnError(error)) throw error;
      try {
        return await this.prisma.transaction.findFirst({
          ...args,
          select: LEGACY_PRE_TOKEN_SELECT,
        } as any);
      } catch (innerErr) {
        if (!isMissingColumnError(innerErr)) throw innerErr;
        return await this.prisma.transaction.findFirst({
          ...args,
          select: BASE_TRANSACTION_SELECT,
        } as any);
      }
    }
  }

  private async findManyTransactionsSafe(args: {
    where: Record<string, unknown>;
    orderBy?: Record<string, unknown>;
    skip?: number;
    take?: number;
  }) {
    try {
      return await this.prisma.transaction.findMany(args as any);
    } catch (error) {
      if (!isMissingColumnError(error)) throw error;
      try {
        return await this.prisma.transaction.findMany({
          ...args,
          select: LEGACY_PRE_TOKEN_SELECT,
        } as any);
      } catch (innerErr) {
        if (!isMissingColumnError(innerErr)) throw innerErr;
        return await this.prisma.transaction.findMany({
          ...args,
          select: BASE_TRANSACTION_SELECT,
        } as any);
      }
    }
  }

  @UseGuards(JwtAuthGuard)
  @Get('receipts/all')
  @ApiBearerAuth('JWT-auth')
  @ApiCookieAuth('accessToken')
  @ApiOperation({ summary: 'Download PDF statement for all user transactions' })
  async downloadAllReceipts(@Req() req: any) {
    const user = await this.prisma.user.findUnique({
      where: { id: req.user.id },
    });

    const transactions = await this.prisma.transaction.findMany({
      where: { userId: req.user.id },
      orderBy: { createdAt: 'desc' },
    });

    if (!transactions.length) {
      throw new NotFoundException('No transactions found for this user.');
    }

    const doc = new ReceiptService().generateTransactionsList(
      transactions,
      user,
    );
    const file = await collectPdfBuffer(doc);
    const filename = `transactions-${req.user.id}.pdf`;

    return {
      success: true,
      message: 'PDF file is downloaded',
      filename,
      file: file.toString('base64'),
    };
  }

  @Get()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiCookieAuth('accessToken')
  @ApiOperation({
    summary: 'List authenticated user transactions',
    description:
      'Returns paginated transactions plus a summary: totalSpend (SUCCESS only), successfulCount, totalTransactions, and lastActivity.',
  })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 10 })
  @ApiQuery({ name: 'status', required: false, example: 'SUCCESS' })
  @ApiQuery({ name: 'type', required: false, example: 'AIRTIME' })
  @ApiQuery({ name: 'from', required: false, example: '2026-01-01' })
  @ApiQuery({ name: 'to', required: false, example: '2026-12-31' })
  async getUserTransactions(
    @Req() req: any,
    @Query('page') page = '1',
    @Query('limit') limit = '10',
    @Query('status') status?: string,
    @Query('type') type?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const userId = req.user?.id as string | undefined;
    if (!userId) {
      throw new UnauthorizedException('User not authenticated');
    }

    const pageNumber = Math.max(Number(page) || 1, 1);
    const pageSize = Math.min(Math.max(Number(limit) || 10, 1), 10000);

    const where: Record<string, unknown> = { userId };

    if (status) {
      where.status = status;
    }

    if (type) {
      where.type = type;
    }

    const createdRange = createdAtRange(from, to);
    if (createdRange) {
      where.createdAt = createdRange;
    }

    const summaryWhere = { userId };

    try {
      const [transactions, total, totalTransactions, successAgg, lastActivity] =
        await Promise.all([
          this.prisma.transaction.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            skip: (pageNumber - 1) * pageSize,
            take: pageSize,
          }),
          this.prisma.transaction.count({ where }),
          this.prisma.transaction.count({ where: summaryWhere }),
          this.prisma.transaction.aggregate({
            where: {
              ...summaryWhere,
              status: 'SUCCESS',
            },
            _sum: { amount: true },
            _count: { _all: true },
          }),
          this.prisma.transaction.findFirst({
            where: summaryWhere,
            orderBy: { createdAt: 'desc' },
            select: {
              id: true,
              status: true,
              type: true,
              amount: true,
              createdAt: true,
              provider: true,
            },
          }),
        ]);

      const totalSpend = Number(successAgg._sum.amount ?? 0);
      const successfulCount = successAgg._count._all;
      const totalPages = Math.max(Math.ceil(total / pageSize), 1);

      const now = Date.now();
      const stalePendingIds: string[] = [];

      for (const t of transactions) {
        if (
          ['PENDING', 'INITIATED', 'PENDING_PAYMENT'].includes(t.status) &&
          t.paymentStatus !== 'PAID'
        ) {
          const ageSec = (now - new Date(t.createdAt).getTime()) / 1000;
          if (ageSec > 10) {
            stalePendingIds.push(t.id);
          }
        }
      }

      if (stalePendingIds.length > 0) {
        console.log(
          '==================================================\n' +
            '[BACKEND LOG][SOURCE: GET TRANSACTIONS LAZY CLEANUP] Updating DB status to CANCELLED for stale IDs:\n' +
            JSON.stringify(stalePendingIds) +
            '\n' +
            '==================================================',
        );
        try {
          await writeTxStatus(this.prisma, {
            where: { id: { in: stalePendingIds } },
            data: {
              status: 'CANCELLED',
              failureReason:
                'Payment link abandoned or cancelled without payment',
            },
            many: true,
          });

          const refreshedTransactions = await this.prisma.transaction.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            skip: (pageNumber - 1) * pageSize,
            take: pageSize,
          });

          return {
            success: true,
            message: 'Transactions fetched successfully.',
            data: refreshedTransactions.map(formatTransaction),
            summary: {
              totalSpend,
              successfulCount,
              totalTransactions,
              lastActivity: lastActivity
                ? {
                    id: lastActivity.id,
                    status:
                      lastActivity.status === 'PENDING' &&
                      stalePendingIds.includes(lastActivity.id)
                        ? 'CANCELLED'
                        : lastActivity.status,
                    type: lastActivity.type,
                    amount: lastActivity.amount,
                    provider: lastActivity.provider,
                    createdAt: lastActivity.createdAt,
                  }
                : null,
            },
            meta: {
              currentPage: pageNumber,
              pageSize,
              totalCount: total,
              totalPages,
            },
          };
        } catch (cleanupErr: any) {
          this.logger.error(
            `Stale transaction cleanup failed: ${cleanupErr?.message || cleanupErr}`,
            cleanupErr?.stack,
          );
        }
      }

      return {
        success: true,
        message: 'Transactions fetched successfully.',
        data: transactions.map(formatTransaction),
        summary: {
          totalSpend,
          successfulCount,
          totalTransactions,
          lastActivity: lastActivity
            ? {
                id: lastActivity.id,
                status: lastActivity.status,
                type: lastActivity.type,
                amount: lastActivity.amount,
                provider: lastActivity.provider,
                createdAt: lastActivity.createdAt,
                date: lastActivity.createdAt,
              }
            : null,
        },
        pagination: {
          page: pageNumber,
          limit: pageSize,
          total,
          totalPages,
          hasNextPage: pageNumber < totalPages,
          hasPreviousPage: pageNumber > 1,
        },
      };
    } catch (error: any) {
      const prismaCode = error?.code as string | undefined;
      const prismaMessage = String(error?.message ?? error);

      this.logger.error(
        `GET /transactions failed for user ${userId}: ${prismaMessage}`,
        error?.stack,
      );

      // P2022 = column does not exist — production schema lagging behind Prisma client
      if (isMissingColumnError(error)) {
        try {
          const fallbackTx = await this.findManyTransactionsSafe({
            where,
            orderBy: { createdAt: 'desc' },
            skip: (pageNumber - 1) * pageSize,
            take: pageSize,
          });
          const total = await this.prisma.transaction.count({ where });

          return {
            success: true,
            message: 'Transactions fetched successfully.',
            data: fallbackTx.map(formatTransaction),
            summary: {
              totalSpend: 0,
              successfulCount: 0,
              totalTransactions: total,
              lastActivity: fallbackTx[0]
                ? {
                    id: fallbackTx[0].id,
                    status: fallbackTx[0].status,
                    type: fallbackTx[0].type,
                    amount: fallbackTx[0].amount,
                    provider: fallbackTx[0].provider,
                    createdAt: fallbackTx[0].createdAt,
                    date: fallbackTx[0].createdAt,
                  }
                : null,
            },
            pagination: {
              page: pageNumber,
              limit: pageSize,
              total,
              totalPages: Math.max(Math.ceil(total / pageSize), 1),
              hasNextPage:
                pageNumber < Math.max(Math.ceil(total / pageSize), 1),
              hasPreviousPage: pageNumber > 1,
            },
          };
        } catch (innerErr) {
          this.logger.error('Fallback transaction query failed:', innerErr);
        }
      }

      throw new InternalServerErrorException(
        'Failed to fetch transactions. Please try again.',
      );
    }
  }

  @Get('by-reference/:reference')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiCookieAuth('accessToken')
  @ApiOperation({ summary: 'Get transaction by payment reference' })
  @ApiParam({ name: 'reference' })
  async getTransactionByReference(
    @Req() req: any,
    @Param('reference') reference: string,
  ) {
    const tx = await this.findFirstTransactionSafe({
      where: {
        userId: req.user.id,
        OR: [{ reference }, { batchReference: reference }],
      },
      orderBy: { createdAt: 'asc' },
    });

    if (!tx) {
      throw new NotFoundException(
        'Transaction not found with provided reference.',
      );
    }

    const batch =
      tx.batchReference !== null && tx.batchReference !== undefined
        ? await this.findManyTransactionsSafe({
            where: {
              userId: req.user.id,
              batchReference: tx.batchReference,
            },
            orderBy: { createdAt: 'asc' },
          })
        : [];

    return {
      success: true,
      message: 'Transaction fetched successfully.',
      data: formatTransaction(tx),
      batch: batch.length > 1 ? batch.map(formatTransaction) : undefined,
      batchReference: tx.batchReference ?? null,
    };
  }

  @Get('paystack/:paystackId')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiCookieAuth('accessToken')
  @ApiOperation({ summary: 'Get transaction by Paystack payment ID' })
  @ApiParam({ name: 'paystackId' })
  async getTransactionByPaystackId(
    @Req() req: any,
    @Param('paystackId') paystackId: string,
  ) {
    const tx = await this.findFirstTransactionSafe({
      where: {
        paystackId,
        userId: req.user.id,
      },
    });

    if (!tx) {
      throw new NotFoundException(
        'Transaction not found with provided paystack id.',
      );
    }

    return {
      success: true,
      message: 'Transaction fetched successfully.',
      data: formatTransaction(tx),
    };
  }

  @Get(':id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiCookieAuth('accessToken')
  @ApiOperation({ summary: 'Get a single transaction by ID' })
  @ApiParam({ name: 'id' })
  async getTransaction(@Req() req: any, @Param('id') id: string) {
    const tx = await this.findFirstTransactionSafe({
      where: {
        id,
        userId: req.user.id,
      },
    });

    if (!tx) {
      throw new NotFoundException('Transaction not found.');
    }

    return formatTransaction(tx);
  }

  @Get(':id/receipt')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiCookieAuth('accessToken')
  @ApiOperation({
    summary:
      'Download PDF receipt. History always returns a single-transaction receipt. Pass batch=true after a bulk airtime payment to download the full batch audit PDF.',
  })
  @ApiParam({ name: 'id' })
  @ApiQuery({
    name: 'batch',
    required: false,
    description:
      'If true and the transaction belongs to a bulk airtime batch, download the combined bulk receipt',
  })
  async downloadReceipt(
    @Req() req: any,
    @Param('id') id: string,
    @Query('batch') batch?: string,
  ) {
    const tx = await this.findFirstTransactionSafe({
      where: { id, userId: req.user.id },
    });

    if (!tx) {
      throw new NotFoundException('Transaction not found.');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: tx.userId },
    });

    const wantBatch =
      batch === 'true' ||
      batch === '1' ||
      String(batch || '').toLowerCase() === 'yes';

    let doc: any;
    let filename = `receipt-${tx.reference}.pdf`;

    if (wantBatch && tx.batchReference) {
      const rows = await this.findManyTransactionsSafe({
        where: {
          userId: req.user.id,
          batchReference: tx.batchReference,
        },
        orderBy: { createdAt: 'asc' },
      });

      if (rows.length > 1) {
        doc = new ReceiptService().generateBulkAirtimeReceipt(rows, user);
        filename = `bulk-airtime-receipt-${tx.batchReference}.pdf`;
      } else {
        doc = new ReceiptService().generate(tx, user);
      }
    } else {
      doc = new ReceiptService().generate(tx, user);
    }

    const file = await collectPdfBuffer(doc);

    return {
      success: true,
      message: 'PDF file is downloaded',
      filename,
      file: file.toString('base64'),
    };
  }
}
