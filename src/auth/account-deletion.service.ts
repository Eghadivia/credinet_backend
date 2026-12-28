import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { FundingEventStatus, TxStatus } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { STAFF_ROLES } from 'src/admin/admin-roles';
import { CloudinaryService } from 'src/cloudinary/cloudinary.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { WalletService } from 'src/wallet/wallet.service';

/** Purchases that are paid but not finished yet; a refund may still be due. */
const IN_PROGRESS_STATUSES: TxStatus[] = [
  TxStatus.PAID,
  TxStatus.PROCESSING,
  TxStatus.PENDING,
  TxStatus.RETRY,
  TxStatus.REFUND_PENDING,
];

/** "https://res.cloudinary.com/x/image/upload/v1/credinet/profile-images/abc.jpg" -> "credinet/profile-images/abc" */
export function cloudinaryPublicId(url?: string | null): string | null {
  const match = String(url || '').match(
    /\/upload\/(?:[^/]+\/)*?(?:v\d+\/)?(credinet\/profile-images\/[^.?#]+)/,
  );
  return match ? match[1] : null;
}

/**
 * A customer deleting their own account. Everything about the user is
 * removed. Two records without personal data are kept so money can never be
 * credited twice (see FundingEvent and VtugateCustomerMap in the schema):
 * - funding references, with the user and wallet ids removed;
 * - the hashed-BVN link to the VTUGate account, because VTUGate will not
 *   issue a second account for the same BVN.
 */
@Injectable()
export class AccountDeletionService {
  private readonly logger = new Logger(AccountDeletionService.name);

  constructor(
    private prisma: PrismaService,
    private wallet: WalletService,
    private cloudinary: CloudinaryService,
  ) {}

  async deleteOwnAccount(userId: string, password: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        role: true,
        email: true,
        phone: true,
        password: true,
        profileImage: true,
        wallet: { select: { balance: true } },
      },
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    if (STAFF_ROLES.includes(user.role)) {
      throw new ForbiddenException(
        'Staff accounts cannot be deleted from settings. Ask a super admin.',
      );
    }
    const passwordOk = await bcrypt.compare(
      String(password || ''),
      user.password,
    );
    if (!passwordOk) {
      throw new BadRequestException('Password is incorrect');
    }

    const balance = Number(user.wallet?.balance ?? 0);
    if (balance > 0) {
      throw new BadRequestException(
        `You cannot delete your account because you have an available wallet balance of ₦${balance.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}. Please withdraw or use your remaining balance before proceeding.`,
      );
    }
    const [inProgress, held] = await Promise.all([
      this.prisma.transaction.count({
        where: {
          userId,
          OR: [
            { status: { in: IN_PROGRESS_STATUSES } },
            { awaitingProviderFinal: true },
          ],
        },
      }),
      this.prisma.fundingEvent.count({
        where: { userId, status: FundingEventStatus.QUARANTINED },
      }),
    ]);
    if (inProgress) {
      throw new BadRequestException(
        'You have a purchase that is still processing. Try again once it has finished.',
      );
    }
    if (held) {
      throw new BadRequestException(
        'A deposit to your wallet is still being reviewed. Contact support before deleting your account.',
      );
    }

    // Records funding references, keeps the BVN link, removes wallet + ledger.
    await this.wallet.archiveUserWallet(userId);

    await this.prisma.$transaction([
      this.prisma.fundingEvent.updateMany({
        where: { userId },
        data: {
          userId: null,
          walletId: null,
          receivingAccount: null,
          reason:
            'User deleted their account; reference kept so it is never credited again',
        },
      }),
      this.prisma.otp.deleteMany({
        where: {
          OR: [{ userId }, { email: user.email }, { phone: user.phone }],
        },
      }),
      this.prisma.supportTicket.deleteMany({ where: { userId } }),
      this.prisma.transaction.deleteMany({ where: { userId } }),
      this.prisma.user.delete({ where: { id: userId } }),
    ]);

    const publicId = cloudinaryPublicId(user.profileImage);
    if (publicId) {
      try {
        await this.cloudinary.deleteImage(publicId);
      } catch (err) {
        this.logger.warn(
          `[ACCOUNT] profile image not removed from Cloudinary: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    this.logger.log(`[ACCOUNT] user deleted their own account user=${userId}`);
    return { success: true, message: 'Your account has been deleted' };
  }
}
