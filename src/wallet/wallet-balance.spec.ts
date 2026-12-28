/* eslint-disable @typescript-eslint/require-await */
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { WalletFundingChannel } from './funding/wallet-funding.types';
import { WalletController } from './wallet.controller';
import { WalletService } from './wallet.service';

/** The balance endpoint is polled every few seconds; it must stay DB-only. */
function setup(row: { balance: Prisma.Decimal; updatedAt: Date } | null) {
  const findUnique = jest.fn(async (_args: unknown) => row);
  const prisma = { wallet: { findUnique } };
  const providerCall = jest.fn(() => {
    throw new Error('payment provider must not be called');
  });
  const channel = {
    name: 'test',
    listCustomers: providerCall,
    createCustomer: providerCall,
    merchantIdentity: providerCall,
  } as unknown as WalletFundingChannel;
  const fundingEnv = { ready: providerCall };
  const service = new WalletService(
    prisma as unknown as PrismaService,
    channel,
    { get: () => undefined } as any,
    fundingEnv as any,
  );
  return { service, findUnique, providerCall };
}

describe('GET /wallet/balance', () => {
  it('returns the stored balance from one database read', async () => {
    const updatedAt = new Date('2026-11-05T08:00:35.000Z');
    const { service, findUnique, providerCall } = setup({
      balance: new Prisma.Decimal('2206.50'),
      updatedAt,
    });

    await expect(service.getBalance('user-1')).resolves.toEqual({
      balance: 2206.5,
      updatedAt,
    });
    expect(findUnique).toHaveBeenCalledTimes(1);
    expect(findUnique.mock.calls[0][0]).toEqual({
      where: { userId: 'user-1' },
      select: { balance: true, updatedAt: true },
    });
    expect(providerCall).not.toHaveBeenCalled();
  });

  it('returns 0 for a user without a wallet', async () => {
    const { service, providerCall } = setup(null);
    await expect(service.getBalance('user-2')).resolves.toEqual({
      balance: 0,
      updatedAt: null,
    });
    expect(providerCall).not.toHaveBeenCalled();
  });

  it('never calls the payment provider, however often it is polled', async () => {
    const { service, findUnique, providerCall } = setup({
      balance: new Prisma.Decimal('100'),
      updatedAt: new Date(),
    });
    for (let i = 0; i < 20; i += 1) {
      await service.getBalance('user-1');
    }
    expect(findUnique).toHaveBeenCalledTimes(20);
    expect(providerCall).not.toHaveBeenCalled();
  });

  it('the controller only returns the logged-in user balance', async () => {
    const wallet = { getBalance: jest.fn(async () => ({ balance: 5 })) };
    const controller = new WalletController(wallet as never);
    await controller.getBalance({ user: { id: 'me' } });
    expect(wallet.getBalance).toHaveBeenCalledWith('me');
  });
});
