/* eslint-disable @typescript-eslint/require-await */
import { FundingEventStatus, UserRole } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import {
  AccountDeletionService,
  cloudinaryPublicId,
} from './account-deletion.service';

const PASSWORD = 'StrongPass1!word';

async function setup(overrides: {
  role?: UserRole;
  balance?: number;
  inProgress?: number;
  held?: number;
  profileImage?: string | null;
}) {
  const user = {
    id: 'user-1',
    role: overrides.role ?? UserRole.USER,
    email: 'a@example.com',
    phone: '08012345678',
    password: await bcrypt.hash(PASSWORD, 4),
    profileImage:
      overrides.profileImage === undefined
        ? 'https://res.cloudinary.com/demo/image/upload/v17/credinet/profile-images/abc123.jpg'
        : overrides.profileImage,
    wallet: { balance: overrides.balance ?? 0 },
  };
  const calls: string[] = [];
  const op = (name: string) =>
    jest.fn((args: unknown) => {
      calls.push(name);
      return { name, args };
    });
  const prisma = {
    user: { findUnique: jest.fn(async () => user), delete: op('user.delete') },
    transaction: {
      count: jest.fn(async () => overrides.inProgress ?? 0),
      deleteMany: op('transaction.deleteMany'),
    },
    fundingEvent: {
      count: jest.fn(async () => overrides.held ?? 0),
      updateMany: op('fundingEvent.updateMany'),
    },
    otp: { deleteMany: op('otp.deleteMany') },
    supportTicket: { deleteMany: op('supportTicket.deleteMany') },
    $transaction: jest.fn(async (ops: unknown[]) => ops),
  };
  const wallet = {
    archiveUserWallet: jest.fn(async () => {
      calls.push('archiveUserWallet');
    }),
  };
  const cloudinary = { deleteImage: jest.fn(async () => ({})) };
  const service = new AccountDeletionService(
    prisma as never,
    wallet as never,
    cloudinary as never,
  );
  return { service, prisma, wallet, cloudinary, calls };
}

describe('Customer deletes their own account', () => {
  it('removes the user, wallet, purchases, tickets, OTPs and profile image', async () => {
    const { service, prisma, cloudinary, calls } = await setup({});

    await expect(
      service.deleteOwnAccount('user-1', PASSWORD),
    ).resolves.toMatchObject({ success: true });

    expect(calls).toEqual([
      'archiveUserWallet',
      'fundingEvent.updateMany',
      'otp.deleteMany',
      'supportTicket.deleteMany',
      'transaction.deleteMany',
      'user.delete',
    ]);
    expect(prisma.otp.deleteMany).toHaveBeenCalledWith({
      where: {
        OR: [
          { userId: 'user-1' },
          { email: 'a@example.com' },
          { phone: '08012345678' },
        ],
      },
    });
    // Funding references stay (so they are never credited again) but no
    // longer point at the user.
    expect(prisma.fundingEvent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'user-1' },
        data: expect.objectContaining({ userId: null, walletId: null }),
      }),
    );
    expect(cloudinary.deleteImage).toHaveBeenCalledWith(
      'credinet/profile-images/abc123',
    );
  });

  it('refuses a wrong password and deletes nothing', async () => {
    const { service, wallet, prisma } = await setup({});
    await expect(service.deleteOwnAccount('user-1', 'wrong')).rejects.toThrow(
      /Password is incorrect/,
    );
    expect(wallet.archiveUserWallet).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses while the wallet still has money', async () => {
    const { service, wallet } = await setup({ balance: 250.5 });
    await expect(service.deleteOwnAccount('user-1', PASSWORD)).rejects.toThrow(
      /You cannot delete your account because you have an available wallet balance of ₦250\.50\. Please withdraw or use your remaining balance before proceeding\./,
    );
    expect(wallet.archiveUserWallet).not.toHaveBeenCalled();
  });

  it('refuses while a purchase is still processing', async () => {
    const { service, wallet } = await setup({ inProgress: 1 });
    await expect(service.deleteOwnAccount('user-1', PASSWORD)).rejects.toThrow(
      /still processing/,
    );
    expect(wallet.archiveUserWallet).not.toHaveBeenCalled();
  });

  it('refuses while a deposit is held for review', async () => {
    const { service, prisma, wallet } = await setup({ held: 1 });
    await expect(service.deleteOwnAccount('user-1', PASSWORD)).rejects.toThrow(
      /being reviewed/,
    );
    expect(prisma.fundingEvent.count).toHaveBeenCalledWith({
      where: { userId: 'user-1', status: FundingEventStatus.QUARANTINED },
    });
    expect(wallet.archiveUserWallet).not.toHaveBeenCalled();
  });

  it('refuses staff accounts', async () => {
    for (const role of [
      UserRole.ADMIN,
      UserRole.CREDINET_ADMIN,
      UserRole.EXEC_ADMIN,
      UserRole.SUPER_ADMIN,
    ]) {
      const { service, wallet } = await setup({ role });
      await expect(
        service.deleteOwnAccount('user-1', PASSWORD),
      ).rejects.toThrow(/Staff accounts/);
      expect(wallet.archiveUserWallet).not.toHaveBeenCalled();
    }
  });

  it('still deletes the account if Cloudinary fails', async () => {
    const { service, cloudinary, calls } = await setup({});
    cloudinary.deleteImage.mockRejectedValueOnce(new Error('down'));
    await expect(
      service.deleteOwnAccount('user-1', PASSWORD),
    ).resolves.toMatchObject({ success: true });
    expect(calls).toContain('user.delete');
  });

  it('reads the Cloudinary id from profile image URLs', () => {
    expect(
      cloudinaryPublicId(
        'https://res.cloudinary.com/d/image/upload/v1700/credinet/profile-images/x_y.png',
      ),
    ).toBe('credinet/profile-images/x_y');
    expect(cloudinaryPublicId('https://example.com/a.png')).toBeNull();
    expect(cloudinaryPublicId(null)).toBeNull();
  });
});
