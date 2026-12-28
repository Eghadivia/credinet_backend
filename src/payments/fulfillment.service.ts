/* eslint-disable eqeqeq */

import { Injectable } from '@nestjs/common';
import { ServiceType, WalletLedgerType } from '@prisma/client';
import {
  classifyVtuGateOutcome,
  extractElectricitySettlement,
  normalizeNigerianPhoneForVtuGate,
} from 'src/integrations/vtugate-response.util';
import { ProviderResolverService } from 'src/integrations/provider-resolver.service';
import type { BuyBulkAirtimeResult } from 'src/integrations/utility-provider.interface';
import { PrismaService } from 'src/prisma/prisma.service';
import { PricingMarkupService } from 'src/pricing/pricing-markup.service';
import {
  clearedProfitPatch,
  realizedProfitPatch,
  type ProfitSnapshot,
} from 'src/pricing/profit-snapshot';
import {
  mergeProviderCommission,
  reconcileVtugateSale,
  storedResaleSnapshot,
} from 'src/pricing/vtugate-sale-pricing';
import { writeTxStatus } from 'src/transactions/write-tx-status';
import { WalletService } from 'src/wallet/wallet.service';
import { hasNetWalletRefund } from 'src/wallet/wallet-ledger.util';
import {
  PROVIDER_FOLLOW_UP_MS,
  settleProviderWatch,
  type ProviderVerdict,
} from './provider-settlement';

function phoneMatchKey(phone: string | null | undefined): string {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.startsWith('234') && digits.length >= 12) {
    return digits.slice(-10);
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    return digits.slice(1);
  }
  return digits.slice(-10);
}

const FINAL_OR_BUSY = [
  'SUCCESS',
  'REFUNDED',
  'FAILED',
  'EXPIRED',
  'CANCELLED',
  'PROCESSING',
];

@Injectable()
export class FulfillmentService {
  constructor(
    private prisma: PrismaService,
    private providerResolver: ProviderResolverService,
    private pricingMarkup: PricingMarkupService,
    private wallet: WalletService,
  ) {}

  /**
   * Data, cable, and education priced at checkout carry the provider/base
   * price on the row (`providerAmount`). Use it as-is: reversing the markup
   * is wrong when a 0% markup charged the face value. Older rows and other
   * services reverse the markup from the customer amount.
   */
  private async chargeQuote(tx: {
    type: string;
    provider: string;
    amount: number;
    providerAmount?: number | null;
    markupPercent?: number | null;
  }): Promise<ProfitSnapshot> {
    const stored = storedResaleSnapshot(tx);
    if (stored) {
      return stored;
    }
    return this.pricingMarkup.quotePurchase(
      tx.type as ServiceType,
      tx.provider,
      Number(tx.amount),
    );
  }

  /**
   * Customer wallet debit stays `tx.amount`. Provider debit and VTUGATE
   * commission are stored separately and are not posted to the customer ledger.
   * A commission already stored on the transaction is left unchanged.
   */
  private saleEconomicsPatch(
    tx: { amount: number; faceValue?: number | null; providerCommission?: number | null },
    result: any,
    quote: ProfitSnapshot,
    completedAt: Date,
  ) {
    const economics = reconcileVtugateSale({
      customerPrice: Number(tx.amount),
      catalogPrice: quote.providerAmount,
      faceValue: result?.faceValue ?? tx.faceValue ?? null,
      chargedAmount: result?.chargedAmount ?? null,
      commissionAmount: result?.commissionAmount ?? null,
    });
    const commission = mergeProviderCommission(
      tx.providerCommission,
      result?.commissionAmount ?? null,
    );
    return {
      ...realizedProfitPatch(
        {
          ...quote,
          providerAmount: economics.providerDebitAmount,
          profitAmount: economics.credinetProfit,
        },
        completedAt,
      ),
      ...(result?.faceValue != null && tx.faceValue == null
        ? { faceValue: Number(result.faceValue) }
        : {}),
      ...(commission.duplicate || commission.amount == null
        ? {}
        : { providerCommission: commission.amount }),
    };
  }

  private async getBatchTransactions(tx: {
    id: string;
    batchReference?: string | null;
  }) {
    if (!tx.batchReference) {
      return [tx] as any[];
    }
    return this.prisma.transaction.findMany({
      where: { batchReference: tx.batchReference },
      orderBy: { createdAt: 'asc' },
    });
  }

  private async updateBatchStatus(
    batchReference: string,
    data: Record<string, unknown>,
  ) {
    await writeTxStatus(this.prisma, {
      where: { batchReference },
      data,
      many: true,
    });
  }

  async debitWalletForTransaction(tx: any, amount?: number) {
    const chargeAmount = Number(amount ?? tx.amount ?? 0);
    await this.wallet.debitPurchase({
      userId: tx.userId,
      amount: chargeAmount,
      transactionId: tx.id,
      note: `${tx.type} ${tx.reference}`,
    });

    await this.prisma.transaction.update({
      where: { id: tx.id },
      data: { paymentStatus: 'PAID' },
    });

    if (tx.batchReference) {
      await this.prisma.transaction.updateMany({
        where: { batchReference: tx.batchReference },
        data: { paymentStatus: 'PAID' },
      });
    }
  }

  async processTransactionFulfillment(tx: any) {
    if (!tx || FINAL_OR_BUSY.includes(tx.status)) {
      console.log(
        '[WALLET][FULFILLMENT] SKIP — already finalized or processing',
        {
          reference: tx?.reference,
          status: tx?.status,
        },
      );
      return;
    }

    const user = await this.prisma.user.findUnique({
      where: { id: tx.userId },
    });

    const attemptRefund = async (reason: string, amountOverride?: number) => {
      const amountNaira = Number(amountOverride ?? tx.amount ?? 0);
      const isPaid = tx.paymentStatus === 'PAID';

      console.log('[WALLET][FULFILLMENT][REFUND] attemptRefund', {
        reference: tx.reference,
        reason,
        amountNaira,
        isPaid,
      });

      if (!isPaid) {
        await this.prisma.transaction.update({
          where: { id: tx.id },
          data: {
            status: 'FAILED',
            failureReason: reason,
            ...clearedProfitPatch(),
          } as any,
        });
        return;
      }

      await this.prisma.transaction.update({
        where: { id: tx.id },
        data: {
          status: 'REFUND_PENDING',
          failureReason: reason,
          ...clearedProfitPatch(),
        } as any,
      });

      try {
        await this.wallet.creditRefund({
          userId: tx.userId,
          amount: amountNaira,
          transactionId: tx.id,
          note: reason,
        });
        await this.prisma.transaction.update({
          where: { id: tx.id },
          data: {
            status: 'REFUNDED',
            failureReason: reason,
            ...clearedProfitPatch(),
          } as any,
        });
      } catch (refundError) {
        console.error('[WALLET][FULFILLMENT][REFUND] credit failed', {
          reference: tx.reference,
          error:
            refundError instanceof Error ? refundError.message : refundError,
        });
        await this.prisma.transaction.update({
          where: { id: tx.id },
          data: {
            status: 'FAILED',
            failureReason: reason,
            ...clearedProfitPatch(),
          } as any,
        });
      }
    };

    await this.prisma.transaction.update({
      where: { id: tx.id },
      data: {
        paymentStatus: 'PAID',
        status: 'PROCESSING',
      },
    });

    if (tx.batchReference) {
      await this.prisma.transaction.updateMany({
        where: {
          batchReference: tx.batchReference,
          id: { not: tx.id },
        },
        data: {
          paymentStatus: 'PAID',
          status: 'PROCESSING',
        },
      });
    }

    const utilityProvider = await this.providerResolver.getProvider();
    const quote = await this.chargeQuote(tx);
    let result: any;

    try {
      if (tx.type === 'ELECTRICITY') {
        const phone = tx.phone || user?.phone;
        if (!tx.meterNumber || !phone) {
          const reason = 'Missing meter number or phone number';
          await this.prisma.transaction.update({
            where: { id: tx.id },
            data: { status: 'FAILED', failureReason: reason } as any,
          });
          await attemptRefund(reason);
          return;
        }
        result = await utilityProvider.buyElectricity({
          disco: tx.provider,
          meter_no: tx.meterNumber,
          phone_number: phone,
          amount: quote.providerAmount,
          customer_reference: tx.reference,
        });
      } else if (tx.type === 'AIRTIME' && tx.batchReference) {
        await this.fulfillBulkAirtime(tx, utilityProvider);
        return;
      } else if (tx.type === 'AIRTIME' || tx.type === 'DATA') {
        if (tx.type === 'AIRTIME') {
          result = await utilityProvider.buyAirtime({
            provider: tx.provider,
            phone_number: tx.phone,
            amount: quote.providerAmount,
            customer_reference: tx.reference,
          });
        } else {
          result = await utilityProvider.buyData({
            provider: tx.provider,
            phone_number: tx.phone,
            amount: quote.providerAmount,
            plan_code: tx.planId ?? '',
            service_id: tx.serviceId ?? undefined,
            customer_reference: tx.reference,
            resalePrice: Number(tx.amount),
          });
        }
      } else if (tx.type === 'CABLE') {
        const smartcardNumber = tx.smartcard ?? tx.phone;
        const phone = tx.phone || user?.phone;
        if (!tx.planId || !smartcardNumber || !phone) {
          const reason = 'Missing cable plan or smartcard details';
          await this.prisma.transaction.update({
            where: { id: tx.id },
            data: { status: 'FAILED', failureReason: reason } as any,
          });
          await attemptRefund(reason);
          return;
        }
        result = await utilityProvider.buyCableTv({
          provider: tx.provider,
          smartcard_number: smartcardNumber,
          phone,
          plan_code: tx.planId,
          amount: quote.providerAmount,
          service_id: tx.serviceId ?? undefined,
          customer_reference: tx.reference,
          resalePrice: Number(tx.amount),
        });
      } else if (tx.type === 'EDUCATION') {
        if (!tx.serviceId || !tx.planId || !tx.phone || !tx.quantity) {
          const reason = 'Missing education plan or quantity details';
          await this.prisma.transaction.update({
            where: { id: tx.id },
            data: { status: 'FAILED', failureReason: reason } as any,
          });
          await attemptRefund(reason);
          return;
        }
        result = await utilityProvider.buyEducation({
          service_id: tx.serviceId,
          phone: tx.phone,
          quantity: tx.quantity,
          product_code: tx.planId,
          amount: quote.providerAmount,
          customer_reference: tx.reference,
          resalePrice: Number(tx.amount),
        });
      } else {
        const reason = 'Unknown transaction type';
        await this.prisma.transaction.update({
          where: { id: tx.id },
          data: { status: 'FAILED', failureReason: reason } as any,
        });
        await attemptRefund(reason);
        return;
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      await this.prisma.transaction.update({
        where: { id: tx.id },
        data: { status: 'FAILED', failureReason: errMsg } as any,
      });
      await attemptRefund(errMsg);
      return;
    }

    const providerVerdict = this.providerVerdict(result);
    if (providerVerdict) {
      await this.applyProviderVerdict(tx, result, providerVerdict);
      return;
    }

    let finalStatus = 'FAILED';
    if (result?.status === '2000') {
      finalStatus = 'SUCCESS';
    } else if (result?.status === '3000') {
      finalStatus = 'RETRY';
    }

    const rawRefundText = String(
      result?.message ?? result?.data?.message ?? result?.error ?? '',
    ).trim();
    const failureReasonStr = rawRefundText || 'Provider purchase failed';

    const electricitySettlement =
      tx.type === 'ELECTRICITY' && finalStatus === 'SUCCESS'
        ? extractElectricitySettlement(result, Number(tx.amount))
        : null;

    const electricityUnits = electricitySettlement
      ? electricitySettlement.isDebtPayment
        ? null
        : electricitySettlement.units ||
          (typeof result?.units === 'string' && result.units.trim()
            ? String(result.units).trim()
            : null)
      : null;

    const electricityToken =
      electricitySettlement && !electricitySettlement.isDebtPayment
        ? electricitySettlement.token
        : null;

    const baseUpdate: Record<string, unknown> = {
      status: finalStatus as any,
      ...(finalStatus === 'SUCCESS'
        ? this.saleEconomicsPatch(tx, result, quote, new Date())
        : clearedProfitPatch()),
      ...(finalStatus === 'FAILED' ? { failureReason: failureReasonStr } : {}),
      ...(electricityUnits ? { units: electricityUnits } : {}),
    };

    const settlementUpdate: Record<string, unknown> = {
      ...(electricityToken ? { token: electricityToken } : {}),
      ...(electricitySettlement?.customerAddress
        ? { serviceAddress: electricitySettlement.customerAddress }
        : {}),
      ...(electricitySettlement?.customerName
        ? { meterCustomerName: electricitySettlement.customerName }
        : {}),
      ...(electricitySettlement?.paymentUsedFor
        ? { paymentUsedFor: electricitySettlement.paymentUsedFor }
        : {}),
      ...(electricitySettlement?.debtBefore != null
        ? { debtBefore: electricitySettlement.debtBefore }
        : {}),
      ...(electricitySettlement?.debtRemaining != null
        ? { debtRemaining: electricitySettlement.debtRemaining }
        : {}),
    };

    if (
      electricitySettlement?.isDebtPayment &&
      !electricityUnits &&
      Object.keys(settlementUpdate).length === 0
    ) {
      const before =
        electricitySettlement.debtBefore != null
          ? electricitySettlement.debtBefore
          : '';
      const remaining =
        electricitySettlement.debtRemaining != null
          ? electricitySettlement.debtRemaining
          : '';
      baseUpdate.units = `DEBT|${remaining}|${before}`;
    }

    try {
      await this.prisma.transaction.update({
        where: { id: tx.id },
        data: { ...baseUpdate, ...settlementUpdate } as any,
      });
    } catch (updateErr: any) {
      const msg = String(updateErr?.message ?? updateErr);
      if (
        /column .* does not exist|Unknown arg|Unknown argument/i.test(msg) &&
        Object.keys(settlementUpdate).length
      ) {
        if (electricitySettlement?.isDebtPayment) {
          baseUpdate.units = `DEBT|${electricitySettlement.debtRemaining ?? ''}|${electricitySettlement.debtBefore ?? ''}`;
        } else if (electricityToken) {
          // No token column: keep the token (customer needs it) over units.
          baseUpdate.units = `TOKEN ${electricityToken}`;
        }
        await this.prisma.transaction.update({
          where: { id: tx.id },
          data: baseUpdate as any,
        });
      } else {
        throw updateErr;
      }
    }

    if (finalStatus === 'RETRY') {
      return;
    }

    if (finalStatus === 'FAILED') {
      await attemptRefund(failureReasonStr);
    }
  }

  async refundPaidTransaction(tx: any, reason: string) {
    if (
      tx.status === 'REFUNDED' ||
      tx.status === 'REFUND_PENDING' ||
      tx.status === 'CANCELLED' ||
      tx.status === 'EXPIRED'
    ) {
      return;
    }

    const amountNaira = Number(tx.amount ?? 0);
    if (tx.paymentStatus !== 'PAID') {
      await this.prisma.transaction.update({
        where: { id: tx.id },
        data: {
          status: 'FAILED',
          failureReason: reason,
          ...clearedProfitPatch(),
        } as any,
      });
      return;
    }

    await this.prisma.transaction.update({
      where: { id: tx.id },
      data: {
        status: 'REFUND_PENDING',
        failureReason: reason,
        ...clearedProfitPatch(),
      } as any,
    });

    try {
      await this.wallet.creditRefund({
        userId: tx.userId,
        amount: amountNaira,
        transactionId: tx.id,
        note: reason,
      });
      await this.prisma.transaction.update({
        where: { id: tx.id },
        data: {
          status: 'REFUNDED',
          failureReason: reason,
          ...clearedProfitPatch(),
        } as any,
      });
    } catch (refundError) {
      console.error('[WALLET][FULFILLMENT][REFUND] credit failed', {
        reference: tx.reference,
        error: refundError instanceof Error ? refundError.message : refundError,
      });
      await this.prisma.transaction.update({
        where: { id: tx.id },
        data: {
          status: 'FAILED',
          failureReason: reason,
          ...clearedProfitPatch(),
        } as any,
      });
    }
  }

  private async fulfillBulkAirtime(
    anchorTx: any,
    utilityProvider: {
      buyBulkAirtime: (p: any) => Promise<BuyBulkAirtimeResult>;
    },
  ) {
    const batch = await this.getBatchTransactions(anchorTx);
    const phones = batch.map((t) => t.phone).filter(Boolean);
    const amountPerPhone = Number(anchorTx.amount) || 0;
    const quote = await this.chargeQuote({
      type: 'AIRTIME',
      provider: anchorTx.provider,
      amount: amountPerPhone,
    });

    let bulkResult: BuyBulkAirtimeResult;
    try {
      const referencesByPhone: Record<string, string> = {};
      for (const member of batch) {
        if (member.phone && member.reference) {
          referencesByPhone[
            normalizeNigerianPhoneForVtuGate(String(member.phone))
          ] = String(member.reference);
        }
      }
      bulkResult = await utilityProvider.buyBulkAirtime({
        provider: anchorTx.provider,
        phone_numbers: phones,
        amount: quote.providerAmount,
        customer_reference: anchorTx.batchReference || anchorTx.reference,
        referencesByPhone,
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      await this.updateBatchStatus(anchorTx.batchReference, {
        status: 'FAILED',
        failureReason: errMsg,
      });
      const total = batch.reduce((sum, t) => sum + Number(t.amount || 0), 0);
      await this.wallet.creditRefund({
        userId: anchorTx.userId,
        amount: total,
        transactionId: anchorTx.id,
        note: errMsg,
      });
      await this.updateBatchStatus(anchorTx.batchReference, {
        status: 'REFUNDED',
        failureReason: errMsg,
      });
      return;
    }

    const resultByPhone = new Map<
      string,
      {
        status: string;
        message?: string;
        amount: number;
        verdict?: 'success' | 'failed' | 'pending';
        providerTransactionId?: string | null;
        initialStatus?: string;
        finalStatus?: string;
        chargedAmount?: number | null;
        commissionAmount?: number | null;
        faceValue?: number | null;
      }
    >();
    for (const row of bulkResult.results ?? []) {
      resultByPhone.set(phoneMatchKey(row.phone), {
        status: row.status,
        message: row.message,
        amount: Number(row.amount) || amountPerPhone,
        verdict: row.verdict,
        providerTransactionId: row.providerTransactionId,
        initialStatus: row.initialStatus,
        finalStatus: row.finalStatus,
        chargedAmount: (row as { chargedAmount?: number | null }).chargedAmount,
        commissionAmount: (row as { commissionAmount?: number | null })
          .commissionAmount,
        faceValue: (row as { faceValue?: number | null }).faceValue,
      });
    }

    const failedTxs: { id: string; amount: number; failureReason: string }[] =
      [];

    for (const member of batch) {
      const match = resultByPhone.get(phoneMatchKey(member.phone));
      const rowStatus = match?.status ?? 'failed';
      const reason =
        match?.message ||
        bulkResult.message ||
        'Provider purchase failed for this number';

      if (match?.verdict) {
        await this.applyProviderVerdict(member, match, match.verdict);
        continue;
      }

      if (rowStatus === 'success') {
        const memberQuote =
          Number(member.amount) === amountPerPhone
            ? quote
            : await this.chargeQuote(member);
        await this.prisma.transaction.update({
          where: { id: member.id },
          data: {
            status: 'SUCCESS',
            failureReason: null,
            ...this.saleEconomicsPatch(member, match, memberQuote, new Date()),
          } as any,
        });
      } else if (rowStatus === 'pending') {
        await this.prisma.transaction.update({
          where: { id: member.id },
          data: { status: 'RETRY', failureReason: reason } as any,
        });
      } else {
        failedTxs.push({
          id: member.id,
          amount: Number(member.amount) || amountPerPhone,
          failureReason: reason,
        });
        await this.prisma.transaction.update({
          where: { id: member.id },
          data: {
            status: 'FAILED',
            failureReason: reason,
            ...clearedProfitPatch(),
          } as any,
        });
      }
    }

    if (!failedTxs.length) {
      return;
    }

    const isInsufficientProviderFunds = (reason: string) =>
      /insufficient\s+(wallet\s+)?(fund|balance)|insufficient\s+fund/i.test(
        reason,
      );

    const quietRefundFailures = failedTxs.filter((t) =>
      isInsufficientProviderFunds(t.failureReason || ''),
    );
    const refundableFailures = failedTxs.filter(
      (t) => !isInsufficientProviderFunds(t.failureReason || ''),
    );

    if (quietRefundFailures.length) {
      const quietAmount = quietRefundFailures.reduce(
        (sum, t) => sum + Number(t.amount || 0),
        0,
      );
      if (quietAmount > 0) {
        await this.wallet.creditRefund({
          userId: anchorTx.userId,
          amount: quietAmount,
          transactionId: anchorTx.id,
          note: 'Provider wallet insufficient — credited silently',
        });
      }
      for (const member of quietRefundFailures) {
        await this.prisma.transaction.update({
          where: { id: member.id },
          data: {
            status: 'FAILED',
            failureReason: member.failureReason,
            ...clearedProfitPatch(),
          } as any,
        });
      }
    }

    if (!refundableFailures.length) {
      return;
    }

    const failedAmount = refundableFailures.reduce(
      (sum, t) => sum + Number(t.amount || 0),
      0,
    );
    const reasonSummary = `Bulk airtime partial failure: ${refundableFailures.length} number(s) failed`;

    for (const member of refundableFailures) {
      await this.prisma.transaction.update({
        where: { id: member.id },
        data: {
          status: 'REFUND_PENDING',
          failureReason: member.failureReason || reasonSummary,
          ...clearedProfitPatch(),
        } as any,
      });
    }

    try {
      await this.wallet.creditRefund({
        userId: anchorTx.userId,
        amount: failedAmount,
        transactionId: anchorTx.id,
        note: reasonSummary,
      });
      for (const member of refundableFailures) {
        await this.prisma.transaction.update({
          where: { id: member.id },
          data: {
            status: 'REFUNDED',
            failureReason: member.failureReason || reasonSummary,
            ...clearedProfitPatch(),
          } as any,
        });
      }
    } catch (refundError) {
      console.error('[WALLET][BULK] refund credit failed', {
        error: refundError instanceof Error ? refundError.message : refundError,
      });
    }
  }

  private providerVerdict(result: any): ProviderVerdict | null {
    const verdict = result?.verdict;
    if (
      verdict === 'success' ||
      verdict === 'failed' ||
      verdict === 'pending'
    ) {
      return verdict;
    }
    return null;
  }

  private providerMeta(result: any, checkedAt: Date) {
    return {
      ...(result?.providerTransactionId
        ? { providerTransactionId: String(result.providerTransactionId) }
        : {}),
      ...(result?.initialStatus
        ? { providerInitialStatus: String(result.initialStatus).slice(0, 240) }
        : {}),
      ...(result?.finalStatus
        ? { providerFinalStatus: String(result.finalStatus).slice(0, 240) }
        : {}),
      providerCheckedAt: checkedAt,
    };
  }

  private async applyProviderVerdict(
    tx: any,
    result: any,
    verdict: ProviderVerdict,
  ) {
    const fresh = await this.prisma.transaction.findUnique({
      where: { id: tx.id },
    });
    if (!fresh) {
      return;
    }
    const refunded = await this.hasRefund(fresh.id);
    const decision = settleProviderWatch({
      now: new Date(),
      createdAt: fresh.createdAt,
      currentStatus: fresh.status,
      alreadyRefunded: refunded,
      verdict,
    });
    const checkedAt = new Date();
    const meta = this.providerMeta(result, checkedAt);
    const delivery =
      decision.status === 'SUCCESS' && fresh.type === 'ELECTRICITY'
        ? this.electricityDeliveryPatch(result, Number(fresh.amount))
        : {};
    const reason = String(
      result?.message || result?.finalStatus || 'Provider purchase failed',
    ).slice(0, 240);

    if (decision.shouldRefund) {
      await this.refundWalletDebit(fresh, reason, meta);
      return;
    }

    const quote = decision.shouldRecordProfit
      ? await this.chargeQuote(fresh)
      : null;
    const lateCommission = mergeProviderCommission(
      fresh.providerCommission,
      result?.commissionAmount ?? null,
    );

    const coreUpdate: Record<string, unknown> = {
      status: decision.status,
      awaitingProviderFinal: decision.keepWatching,
      ...meta,
      ...(decision.clearProfit ? clearedProfitPatch() : {}),
      ...(quote ? this.saleEconomicsPatch(fresh, result, quote, checkedAt) : {}),
      ...(!quote &&
      decision.status === 'SUCCESS' &&
      !lateCommission.duplicate &&
      lateCommission.amount != null
        ? { providerCommission: lateCommission.amount }
        : {}),
      ...(!quote &&
      decision.status === 'SUCCESS' &&
      fresh.faceValue == null &&
      result?.faceValue != null
        ? { faceValue: Number(result.faceValue) }
        : {}),
      ...(decision.status === 'SUCCESS' ? { failureReason: null } : {}),
    };

    try {
      await this.prisma.transaction.update({
        where: { id: fresh.id },
        data: { ...coreUpdate, ...delivery } as any,
      });
    } catch (updateErr: any) {
      const msg = String(updateErr?.message ?? updateErr);
      if (
        /column .* does not exist|Unknown arg|Unknown argument/i.test(msg) &&
        Object.keys(delivery).length
      ) {
        const fallbackDelivery: Record<string, unknown> = {};
        // No token column: keep the token (customer needs it) over units.
        if (delivery.token) {
          fallbackDelivery.units = `TOKEN ${String(delivery.token)}`;
        } else if (delivery.units) {
          fallbackDelivery.units = delivery.units;
        }
        await this.prisma.transaction.update({
          where: { id: fresh.id },
          data: { ...coreUpdate, ...fallbackDelivery } as any,
        });
      } else {
        throw updateErr;
      }
    }
  }

  private electricityDeliveryPatch(result: any, amountPaid?: number) {
    const settlement = extractElectricitySettlement(result, amountPaid);
    const isDebt = Boolean(result?.isDebtPayment || settlement.isDebtPayment);
    const patch: Record<string, unknown> = {};

    const resolvedUnits =
      !isDebt &&
      (settlement.units ||
        (typeof result?.units === 'string' && result.units.trim()
          ? result.units.trim()
          : null));
    if (resolvedUnits) {
      patch.units = resolvedUnits;
    }

    const resolvedToken =
      !isDebt &&
      (settlement.token ||
        (typeof result?.electricityToken === 'string' &&
        result.electricityToken.trim()
          ? result.electricityToken.trim()
          : typeof result?.token === 'string' && result.token.trim()
            ? result.token.trim()
            : null));
    if (resolvedToken) {
      patch.token = resolvedToken;
    }

    const serviceAddress =
      settlement.customerAddress || result?.serviceAddress || null;
    if (serviceAddress) {
      patch.serviceAddress = serviceAddress;
    }

    const meterCustomerName =
      settlement.customerName || result?.meterCustomerName || null;
    if (meterCustomerName) {
      patch.meterCustomerName = meterCustomerName;
    }

    const paymentUsedFor =
      settlement.paymentUsedFor || result?.paymentUsedFor || null;
    if (paymentUsedFor) {
      patch.paymentUsedFor = paymentUsedFor;
    }

    const debtBefore = settlement.debtBefore ?? result?.debtBefore;
    if (debtBefore != null) {
      patch.debtBefore = debtBefore;
    }

    const debtRemaining = settlement.debtRemaining ?? result?.debtRemaining;
    if (debtRemaining != null) {
      patch.debtRemaining = debtRemaining;
    }

    if (isDebt && !patch.units) {
      patch.units = `DEBT|${debtRemaining ?? ''}|${debtBefore ?? ''}`;
    }

    return patch;
  }

  private async hasRefund(transactionId: string) {
    const [credits, clawbacks] = await Promise.all([
      this.prisma.walletLedger.count({
        where: { transactionId, type: WalletLedgerType.CREDIT_REFUND },
      }),
      this.prisma.walletLedger.count({
        where: {
          transactionId,
          type: WalletLedgerType.ADJUST,
          note: { contains: 'false refund' },
        },
      }),
    ]);
    return hasNetWalletRefund(credits, clawbacks);
  }

  private async refundWalletDebit(
    tx: {
      id: string;
      userId: string;
      amount: number;
      status: string;
      batchReference?: string | null;
    },
    reason: string,
    meta: Record<string, unknown>,
  ) {
    if (await this.hasRefund(tx.id)) {
      await this.prisma.transaction.update({
        where: { id: tx.id },
        data: {
          status: 'REFUNDED',
          failureReason: reason,
          awaitingProviderFinal: false,
          ...clearedProfitPatch(),
          ...meta,
        } as any,
      });
      return;
    }

    const ownDebit = await this.prisma.walletLedger.findFirst({
      where: { transactionId: tx.id, type: WalletLedgerType.DEBIT_PURCHASE },
      orderBy: { createdAt: 'asc' },
    });
    let anchorDebit = null;
    if (!ownDebit && tx.batchReference) {
      const anchor = await this.prisma.transaction.findFirst({
        where: {
          batchReference: tx.batchReference,
          reference: tx.batchReference,
        },
        select: { id: true },
      });
      if (anchor) {
        anchorDebit = await this.prisma.walletLedger.findFirst({
          where: {
            transactionId: anchor.id,
            type: WalletLedgerType.DEBIT_PURCHASE,
          },
        });
      }
    }
    if (!ownDebit && !anchorDebit) {
      await this.prisma.transaction.update({
        where: { id: tx.id },
        data: {
          status: 'FAILED',
          failureReason: reason,
          awaitingProviderFinal: false,
          ...clearedProfitPatch(),
          ...meta,
        } as any,
      });
      return;
    }

    const amount = Number(ownDebit?.amount ?? tx.amount);
    await this.prisma.transaction.update({
      where: { id: tx.id },
      data: {
        status: 'REFUND_PENDING',
        failureReason: reason,
        awaitingProviderFinal: false,
        ...clearedProfitPatch(),
        ...meta,
      } as any,
    });
    try {
      await this.wallet.creditRefund({
        userId: tx.userId,
        amount,
        transactionId: tx.id,
        note: reason,
      });
      await this.prisma.transaction.update({
        where: { id: tx.id },
        data: {
          status: 'REFUNDED',
          failureReason: reason,
          awaitingProviderFinal: false,
          ...clearedProfitPatch(),
        } as any,
      });
    } catch (refundError) {
      console.error('[WALLET][FULFILLMENT][REFUND] credit failed', {
        reference: tx.id,
        error: refundError instanceof Error ? refundError.message : refundError,
      });
      await this.prisma.transaction.update({
        where: { id: tx.id },
        data: {
          status: 'FAILED',
          failureReason: reason,
          awaitingProviderFinal: false,
          ...clearedProfitPatch(),
        } as any,
      });
    }
  }

  async reconcileOpenProviderPurchases() {
    const oldest = new Date(Date.now() - PROVIDER_FOLLOW_UP_MS);
    const rows = await this.prisma.transaction.findMany({
      where: {
        awaitingProviderFinal: true,
        paymentStatus: 'PAID',
        status: { in: ['PROCESSING', 'SUCCESS', 'RETRY'] },
      },
      orderBy: { createdAt: 'asc' },
      take: 40,
    });

    const provider = await this.providerResolver.getProvider();
    for (const tx of rows) {
      if (!provider.queryPurchaseStatus) {
        if (tx.createdAt < oldest) {
          await this.prisma.transaction.update({
            where: { id: tx.id },
            data: {
              awaitingProviderFinal: false,
              providerCheckedAt: new Date(),
            },
          });
        }
        continue;
      }
      const lookupId = tx.providerTransactionId || tx.reference;
      const raw = await provider.queryPurchaseStatus(lookupId);
      const verdict = classifyVtuGateOutcome(raw);
      await this.applyProviderVerdict(
        tx,
        {
          verdict,
          _raw: raw,
          message:
            raw && typeof raw === 'object'
              ? (raw as { message?: string }).message
              : undefined,
          finalStatus:
            raw && typeof raw === 'object'
              ? JSON.stringify((raw as { message?: string }).message ?? verdict)
              : verdict,
          providerTransactionId: tx.providerTransactionId,
        },
        verdict,
      );
    }
  }

  async applyProviderWebhook(event: {
    externalReference?: string;
    transactionId?: string;
    payload: unknown;
  }) {
    const reference = event.externalReference?.trim();
    const tx = reference
      ? await this.prisma.transaction.findUnique({ where: { reference } })
      : event.transactionId
        ? await this.prisma.transaction.findFirst({
            where: { providerTransactionId: event.transactionId },
          })
        : null;
    if (!tx || !tx.awaitingProviderFinal) {
      return { applied: false };
    }
    const verdict = classifyVtuGateOutcome(event.payload);
    await this.applyProviderVerdict(
      tx,
      {
        verdict,
        _raw: event.payload,
        message:
          event.payload && typeof event.payload === 'object'
            ? (event.payload as { message?: string }).message
            : undefined,
        providerTransactionId: event.transactionId || tx.providerTransactionId,
        finalStatus: verdict,
      },
      verdict,
    );
    return { applied: true };
  }
}
