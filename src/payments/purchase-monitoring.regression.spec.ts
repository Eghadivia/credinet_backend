/* eslint-disable @typescript-eslint/require-await */
/**
 * Regression guard for VTUGate purchase-status monitoring. These behaviours
 * must not change while wallet funding is isolated:
 * - the 5-minute purchase cron still runs retry, expiry and status follow-up,
 * - every open purchase is re-checked with VTUGate on every run,
 * - a purchase VTUGate first accepted and later fails is refunded once,
 * - purchase webhooks are routed to fulfillment even when funding is off.
 */
import 'reflect-metadata';
import { ServiceUnavailableException } from '@nestjs/common';
import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';
import { CronExpression } from '@nestjs/schedule';
import { WalletLedgerType } from '@prisma/client';
import { classifyVtuGateOutcome } from 'src/integrations/vtugate-response.util';
import { PaymentsService } from './payments.service';
import { FulfillmentService } from './fulfillment.service';
import { VtuGateWebhookController } from 'src/wallet/vtugate-webhook.controller';
import { WalletService } from 'src/wallet/wallet.service';

const PENDING = { status: true, data: { status: 'pending' } };
const FAILED = { status: true, data: { status: 'failed' } };

describe('Purchase cron jobs (unchanged)', () => {
  it('purchase monitoring cron is still every 5 minutes', () => {
    const opts = Reflect.getMetadata(
      SCHEDULE_CRON_OPTIONS,
      PaymentsService.prototype.handleCronJobs,
    );
    expect(opts?.cronTime).toBe('0 */5 * * * *');
  });

  it('runs retry, expiry and provider status follow-up on every tick', async () => {
    const calls: string[] = [];
    const fulfillment = {
      reconcileOpenProviderPurchases: jest.fn(async () => {
        calls.push('status-follow-up');
      }),
    };
    const service = new PaymentsService({} as never, fulfillment as never);
    jest.spyOn(service, 'retryTransactions').mockImplementation(async () => {
      calls.push('retry');
    });
    jest
      .spyOn(service, 'expireStalePendingTransactions')
      .mockImplementation(async () => {
        calls.push('expire');
      });

    await service.handleCronJobs();
    await service.handleCronJobs();

    expect(calls).toEqual([
      'retry',
      'expire',
      'status-follow-up',
      'retry',
      'expire',
      'status-follow-up',
    ]);
  });

  it('funding reconciliation keeps its own separate 1-minute schedule', () => {
    const opts = Reflect.getMetadata(
      SCHEDULE_CRON_OPTIONS,
      WalletService.prototype.reconcileFundingHistory,
    );
    expect(opts?.cronTime).toBe(CronExpression.EVERY_MINUTE);
  });
});

describe('Repeated VTUGate status checks (unchanged)', () => {
  function setup(statuses: unknown[]) {
    const tx = {
      id: 'tx-1',
      userId: 'user-1',
      reference: 'tx_1793672795194',
      providerTransactionId: 'vg-123',
      type: 'DATA',
      provider: 'MTN',
      amount: 388.5,
      status: 'SUCCESS',
      paymentStatus: 'PAID',
      awaitingProviderFinal: true,
      batchReference: null,
      providerCommission: null,
      faceValue: null,
      createdAt: new Date(Date.now() - 2 * 60 * 1000),
    };
    const ledger = [
      {
        id: 'l1',
        transactionId: 'tx-1',
        type: WalletLedgerType.DEBIT_PURCHASE,
        amount: 388.5,
        createdAt: new Date(),
      },
    ];
    const updates: any[] = [];
    const prisma = {
      transaction: {
        findMany: jest.fn(async () => (tx.awaitingProviderFinal ? [{ ...tx }] : [])),
        findUnique: jest.fn(async () => ({ ...tx })),
        findFirst: jest.fn(async () => null),
        update: jest.fn(async ({ data }: any) => {
          updates.push(data);
          Object.assign(tx, data);
          return { ...tx };
        }),
      },
      walletLedger: {
        count: jest.fn(async ({ where }: any) =>
          ledger.filter(
            (l) => l.transactionId === where.transactionId && l.type === where.type,
          ).length,
        ),
        findFirst: jest.fn(async ({ where }: any) =>
          ledger.find(
            (l) => l.transactionId === where.transactionId && l.type === where.type,
          ) ?? null,
        ),
      },
    };
    const queue = [...statuses];
    const provider = {
      queryPurchaseStatus: jest.fn(async () => queue.shift()),
    };
    const wallet = {
      creditRefund: jest.fn(async (p: any) => {
        ledger.push({
          id: `r${ledger.length}`,
          transactionId: p.transactionId,
          type: WalletLedgerType.CREDIT_REFUND,
          amount: p.amount,
          createdAt: new Date(),
        });
        return { credited: true };
      }),
    };
    const service = new FulfillmentService(
      prisma as never,
      { getProvider: async () => provider } as never,
      {} as never,
      wallet as never,
    );
    return { service, tx, provider, wallet, updates };
  }

  it('fixture payloads classify as expected', () => {
    expect(classifyVtuGateOutcome(PENDING)).toBe('pending');
    expect(classifyVtuGateOutcome(FAILED)).toBe('failed');
  });

  it('keeps checking while VTUGate is pending, then refunds once when it fails', async () => {
    const { service, tx, provider, wallet } = setup([PENDING, PENDING, FAILED, FAILED]);

    await service.reconcileOpenProviderPurchases();
    await service.reconcileOpenProviderPurchases();
    expect(provider.queryPurchaseStatus).toHaveBeenCalledTimes(2);
    expect(provider.queryPurchaseStatus).toHaveBeenCalledWith('vg-123');
    expect(tx.status).toBe('SUCCESS');
    expect(tx.awaitingProviderFinal).toBe(true);
    expect(wallet.creditRefund).not.toHaveBeenCalled();

    await service.reconcileOpenProviderPurchases();
    expect(provider.queryPurchaseStatus).toHaveBeenCalledTimes(3);
    expect(wallet.creditRefund).toHaveBeenCalledTimes(1);
    expect(wallet.creditRefund).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1', amount: 388.5, transactionId: 'tx-1' }),
    );
    expect(tx.status).toBe('REFUNDED');
    expect(tx.awaitingProviderFinal).toBe(false);

    // Once settled it is not checked or refunded again.
    await service.reconcileOpenProviderPurchases();
    expect(provider.queryPurchaseStatus).toHaveBeenCalledTimes(3);
    expect(wallet.creditRefund).toHaveBeenCalledTimes(1);
  });
});

describe('Purchase webhook routing (unchanged by funding isolation)', () => {
  function controller(fundingEnabled: boolean) {
    const wallet = {
      verifyWebhookSignature: jest.fn(() => true),
      fundingState: jest.fn(async () => ({ enabled: fundingEnabled, environment: 'development' })),
      handleIncomingWebhook: jest.fn(async () => ({ received: true })),
    };
    const fulfillment = { applyProviderWebhook: jest.fn(async () => ({ applied: true })) };
    const c = new VtuGateWebhookController(wallet as never, fulfillment as never);
    const send = (body: unknown) =>
      c.handle({ body: JSON.stringify(body), headers: {} }, 'sig');
    return { wallet, fulfillment, send };
  }

  const purchaseEvent = {
    event: 'transaction.updated',
    data: { external_reference: 'tx_1793672795194', status: 'failed' },
  };
  const fundingEvent = {
    event: 'customer.wallet.funded',
    data: { external_ref: 'live_u1', amount: 1989, ref_no: 'pp_1' },
  };

  it.each([true, false])(
    'routes purchase status webhooks to fulfillment (funding enabled=%s)',
    async (enabled) => {
      const { wallet, fulfillment, send } = controller(enabled);
      await expect(send(purchaseEvent)).resolves.toEqual({ received: true });
      expect(fulfillment.applyProviderWebhook).toHaveBeenCalledWith({
        externalReference: 'tx_1793672795194',
        transactionId: undefined,
        payload: purchaseEvent.data,
      });
      expect(wallet.fundingState).not.toHaveBeenCalled();
      expect(wallet.handleIncomingWebhook).not.toHaveBeenCalled();
    },
  );

  it('routes by provider transaction_id too', async () => {
    const { fulfillment, send } = controller(false);
    await send({ event: 'transaction.updated', data: { transaction_id: 'vg-9' } });
    expect(fulfillment.applyProviderWebhook).toHaveBeenCalledWith(
      expect.objectContaining({ transactionId: 'vg-9' }),
    );
  });

  it('sends funding webhooks to the wallet only when funding is enabled', async () => {
    const on = controller(true);
    await on.send(fundingEvent);
    expect(on.wallet.handleIncomingWebhook).toHaveBeenCalledTimes(1);
    expect(on.fulfillment.applyProviderWebhook).not.toHaveBeenCalled();

    const off = controller(false);
    await expect(off.send(fundingEvent)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(off.wallet.handleIncomingWebhook).not.toHaveBeenCalled();
  });
});
