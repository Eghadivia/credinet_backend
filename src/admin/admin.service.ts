import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import {
  Prisma,
  ServiceType,
  TicketStatus,
  TxStatus,
  UserRole,
  UserStatus,
} from '@prisma/client';
import * as bcrypt from 'bcrypt';
import type { Response } from 'express';
import { CreateStaffDto } from './dto/create-staff.dto';
import { WalletService } from 'src/wallet/wallet.service';
import { AdminProfitService } from './admin-profit.service';
import { roundMoney } from 'src/pricing/profit-snapshot';
import { STAFF_ROLES } from './admin-roles';
import { effectiveInvitationStatus } from './admin-invitation.util';
import {
  APP_TIME_ZONE,
  createdAtRange,
  formatLagosDateTime,
  formatLagosIsoDate,
  lagosDateParts,
  lagosMonthLabel,
  lagosStart,
  lagosWeekBounds,
  lagosWeekdayName,
  parseLagosDate,
  shiftLagosDate,
} from 'src/time/lagos-time';

const SUCCESS_STATUSES: TxStatus[] = [TxStatus.SUCCESS];
const FAILED_STATUSES: TxStatus[] = [TxStatus.FAILED];
const PENDING_STATUSES: TxStatus[] = [
  TxStatus.PENDING,
  TxStatus.PROCESSING,
  TxStatus.PAID,
  TxStatus.INITIATED,
  TxStatus.PENDING_PAYMENT,
  TxStatus.RETRY,
];

const SERVICE_LABELS: Record<ServiceType, string> = {
  [ServiceType.AIRTIME]: 'Airtime',
  [ServiceType.DATA]: 'Data bundles',
  [ServiceType.CABLE]: 'Cable TV',
  [ServiceType.ELECTRICITY]: 'Electricity',
  [ServiceType.EDUCATION]: 'Education',
};

function capitalizeWords(str: string): string {
  if (!str) {
    return '';
  }
  return str
    .split(/\s+/)
    .map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : ''))
    .join(' ');
}

function pctDelta(current: number, previous: number): number | null {
  if (previous === 0) {
    return current === 0 ? 0 : 100;
  }
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

function displayTxnId(reference: string): string {
  const tail = reference.replace(/\W/g, '').slice(-6).toUpperCase();
  return `TXN-${tail || reference.slice(0, 6)}`;
}

function mapTxStatusForUi(status: TxStatus): string {
  if (SUCCESS_STATUSES.includes(status)) {
    return 'Successful';
  }
  if (status === TxStatus.REFUNDED || status === TxStatus.REFUND_PENDING) {
    return status === TxStatus.REFUNDED ? 'Refunded' : 'Refund pending';
  }
  if (FAILED_STATUSES.includes(status)) {
    return 'Failed';
  }
  if (PENDING_STATUSES.includes(status)) {
    return 'Pending';
  }
  return status;
}

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly wallet: WalletService,
    private readonly profit: AdminProfitService,
  ) {}

  async getUserStats() {
    const now = new Date();
    const sevenDaysAgo = lagosStart(shiftLagosDate(lagosDateParts(now), -7));

    const [totalUsers, newUsers7d, restrictedUsers] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.user.count({ where: { createdAt: { gte: sevenDaysAgo } } }),
      this.prisma.user.count({ where: { status: UserStatus.RESTRICTED } }),
    ]);

    return {
      totalUsers,
      newUsers7d,
      restrictedUsers,
    };
  }

  async getDashboard(actorRole: UserRole) {
    if (actorRole === UserRole.USER) {
      throw new ForbiddenException();
    }

    const now = new Date();
    const curStart = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const prevStart = new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000);
    const prevEnd = curStart;

    const today = lagosDateParts(now);
    const dayStart = lagosStart(today);
    const dayEnd = lagosStart(shiftLagosDate(today, 1));

    const [
      totalCur,
      totalPrev,
      successCur,
      successPrev,
      failedCur,
      failedPrev,
      pendingCur,
      pendingPrev,
      dailyRevenueAgg,
      retryFromFailed,
      pendingSettleSample,
    ] = await Promise.all([
      this.prisma.transaction.count({
        where: { createdAt: { gte: curStart } },
      }),
      this.prisma.transaction.count({
        where: { createdAt: { gte: prevStart, lt: prevEnd } },
      }),
      this.prisma.transaction.count({
        where: {
          createdAt: { gte: curStart },
          status: { in: SUCCESS_STATUSES },
        },
      }),
      this.prisma.transaction.count({
        where: {
          createdAt: { gte: prevStart, lt: prevEnd },
          status: { in: SUCCESS_STATUSES },
        },
      }),
      this.prisma.transaction.count({
        where: {
          createdAt: { gte: curStart },
          status: { in: FAILED_STATUSES },
        },
      }),
      this.prisma.transaction.count({
        where: {
          createdAt: { gte: prevStart, lt: prevEnd },
          status: { in: FAILED_STATUSES },
        },
      }),
      this.prisma.transaction.count({
        where: {
          createdAt: { gte: curStart },
          status: { in: PENDING_STATUSES },
        },
      }),
      this.prisma.transaction.count({
        where: {
          createdAt: { gte: prevStart, lt: prevEnd },
          status: { in: PENDING_STATUSES },
        },
      }),
      this.prisma.transaction.aggregate({
        where: {
          createdAt: { gte: dayStart, lt: dayEnd },
          status: { in: SUCCESS_STATUSES },
        },
        _sum: { amount: true },
      }),
      this.prisma.transaction.count({
        where: {
          createdAt: { gte: curStart },
          status: TxStatus.RETRY,
        },
      }),
      this.prisma.transaction.findMany({
        where: {
          createdAt: { gte: curStart },
          status: { in: SUCCESS_STATUSES },
        },
        select: { createdAt: true, updatedAt: true },
        take: 500,
        orderBy: { updatedAt: 'desc' },
      }),
    ]);

    const totalAll = await this.prisma.transaction.count();
    const successAll = await this.prisma.transaction.count({
      where: { status: { in: SUCCESS_STATUSES } },
    });
    const failedAll = await this.prisma.transaction.count({
      where: { status: { in: FAILED_STATUSES } },
    });
    const pendingAll = await this.prisma.transaction.count({
      where: { status: { in: PENDING_STATUSES } },
    });

    const successRate =
      totalAll === 0 ? null : Math.round((successAll / totalAll) * 1000) / 10;

    let avgSettleMs: number | null = null;
    if (pendingSettleSample.length) {
      const deltas = pendingSettleSample.map(
        (r) => r.updatedAt.getTime() - r.createdAt.getTime(),
      );
      avgSettleMs =
        deltas.reduce((a, b) => a + b, 0) / Math.max(1, deltas.length);
    }

    const dailyRevenue = dailyRevenueAgg._sum.amount ?? 0;
    const failedForRecovery = failedCur + retryFromFailed;
    const retryRecoveryRate =
      failedForRecovery === 0
        ? null
        : Math.round((retryFromFailed / failedForRecovery) * 1000) / 10;

    return {
      kpis: {
        totalTransactions: {
          value: totalAll,
          changePct: pctDelta(totalCur, totalPrev),
        },
        successfulTransactions: {
          value: successAll,
          successRatePct: successRate,
          changePct: pctDelta(successCur, successPrev),
        },
        failedTransactions: {
          value: failedAll,
          retryRecoveryRatePct: retryRecoveryRate,
          changePct: pctDelta(failedCur, failedPrev),
        },
        pendingTransactions: {
          value: pendingAll,
          avgSettleMs,
          changePct: pctDelta(pendingCur, pendingPrev),
        },
        dailyRevenue: {
          currency: 'NGN',
          amount: dailyRevenue,
        },
      },
    };
  }

  async getWeeklyActivity(anchorDate?: string) {
    const anchorParts = anchorDate ? parseLagosDate(anchorDate) : null;
    const anchor = anchorParts ? lagosStart(anchorParts) : new Date();
    const week = lagosWeekBounds(anchor);
    const previous = lagosWeekBounds(
      new Date(week.from.getTime() - 60 * 60 * 1000),
    );

    const [currentRows, previousRows] = await Promise.all([
      this.aggregateDailyActivity(week.from, week.to),
      this.aggregateDailyActivity(previous.from, previous.to),
    ]);

    const byDate = new Map(currentRows.map((row) => [row.day, row]));
    const dailyActivity = week.days.map((parts) => {
      const date = formatLagosIsoDate(parts);
      const row = byDate.get(date);
      return {
        date,
        day: lagosWeekdayName(parts),
        transactions: row?.transactions ?? 0,
        successful: row?.successful ?? 0,
        failed: row?.failed ?? 0,
        revenue: roundMoney(row?.revenue ?? 0),
        profit: roundMoney(row?.profit ?? 0),
      };
    });

    const sum = (rows: typeof dailyActivity, key: 'transactions' | 'revenue') =>
      rows.reduce((total, row) => total + row[key], 0);
    const previousTransactions = previousRows.reduce(
      (total, row) => total + row.transactions,
      0,
    );
    const previousRevenue = previousRows.reduce(
      (total, row) => total + row.revenue,
      0,
    );

    return {
      timezone: APP_TIME_ZONE,
      week: {
        startDate: week.startDate,
        endDate: week.endDate,
      },
      trend: {
        transactionsChangePct: pctDelta(
          sum(dailyActivity, 'transactions'),
          previousTransactions,
        ),
        revenueChangePct: pctDelta(
          sum(dailyActivity, 'revenue'),
          previousRevenue,
        ),
      },
      dailyActivity,
    };
  }

  private async aggregateDailyActivity(from: Date, to: Date) {
    const rows = await this.prisma.$queryRaw<
      {
        day: string;
        transactions: number;
        successful: number;
        failed: number;
        revenue: number;
        profit: number;
      }[]
    >`
      SELECT to_char("createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Lagos', 'YYYY-MM-DD') AS day,
             COUNT(*)::int AS transactions,
             COUNT(*) FILTER (WHERE status = 'SUCCESS')::int AS successful,
             COUNT(*) FILTER (WHERE status = 'FAILED')::int AS failed,
             COALESCE(SUM(amount) FILTER (WHERE status = 'SUCCESS'), 0)::float AS revenue,
             COALESCE(SUM("profitAmount") FILTER (WHERE status = 'SUCCESS'), 0)::float AS profit
      FROM "Transaction"
      WHERE "createdAt" >= ${from}
        AND "createdAt" < ${to}
      GROUP BY 1
      ORDER BY 1
    `;

    return rows.map((row) => ({
      day: String(row.day).slice(0, 10),
      transactions: Number(row.transactions) || 0,
      successful: Number(row.successful) || 0,
      failed: Number(row.failed) || 0,
      revenue: Number(row.revenue) || 0,
      profit: Number(row.profit) || 0,
    }));
  }

  async getMonthlyRevenueAnalytics(year: number) {
    const rows = await this.prisma.$queryRaw<
      { month: number; type: ServiceType; revenue: number }[]
    >`
      SELECT EXTRACT(MONTH FROM ("createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Lagos'))::int AS month,
             type::text AS type,
             COALESCE(SUM(amount), 0)::float AS revenue
      FROM "Transaction"
      WHERE status = 'SUCCESS'
        AND EXTRACT(YEAR FROM ("createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Lagos')) = ${year}
      GROUP BY 1, 2
      ORDER BY 1, 2
    `;

    const byMonth: Record<number, Partial<Record<ServiceType, number>>> = {};
    for (let m = 1; m <= 12; m++) {
      byMonth[m] = {};
    }
    for (const r of rows) {
      byMonth[r.month] = {
        ...byMonth[r.month],
        [r.type]: r.revenue,
      };
    }

    return {
      year,
      series: Object.entries(byMonth).map(([month, revenueByType]) => ({
        month: Number(month),
        label: lagosMonthLabel(year, Number(month)),
        revenueByType,
        labels: SERVICE_LABELS,
      })),
    };
  }

  async getMonthlyTransactionVolume(year: number) {
    const rows = await this.prisma.$queryRaw<
      { month: number; type: ServiceType; count: bigint }[]
    >`
      SELECT EXTRACT(MONTH FROM ("createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Lagos'))::int AS month,
             type::text AS type,
             COUNT(*)::bigint AS count
      FROM "Transaction"
      WHERE EXTRACT(YEAR FROM ("createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Lagos')) = ${year}
      GROUP BY 1, 2
      ORDER BY 1, 2
    `;

    const byMonth: Record<number, Partial<Record<ServiceType, number>>> = {};
    for (let m = 1; m <= 12; m++) {
      byMonth[m] = {};
    }
    for (const r of rows) {
      byMonth[r.month] = {
        ...byMonth[r.month],
        [r.type]: Number(r.count),
      };
    }

    return {
      year,
      series: Object.entries(byMonth).map(([month, counts]) => ({
        month: Number(month),
        countByType: counts,
        labels: SERVICE_LABELS,
      })),
    };
  }

  async globalSearch(q: string, actorRole: UserRole) {
    const term = q?.trim();
    if (!term || term.length < 2) {
      throw new BadRequestException('Query must be at least 2 characters');
    }

    const userRoleFilter: Prisma.UserWhereInput =
      actorRole === UserRole.SUPER_ADMIN ? {} : { role: UserRole.USER };

    const [users, transactions, tickets] = await Promise.all([
      this.prisma.user.findMany({
        where: {
          ...userRoleFilter,
          OR: [
            { firstName: { contains: term, mode: 'insensitive' } },
            { lastName: { contains: term, mode: 'insensitive' } },
            { email: { contains: term, mode: 'insensitive' } },
            { phone: { contains: term, mode: 'insensitive' } },
          ],
        },
        take: 8,
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          phone: true,
          role: true,
          status: true,
        },
      }),
      this.prisma.transaction.findMany({
        where: {
          AND: [
            ...(Object.keys(userRoleFilter).length
              ? [{ user: userRoleFilter }]
              : []),
            {
              OR: [
                { reference: { contains: term, mode: 'insensitive' } },
                {
                  user: {
                    OR: [
                      { firstName: { contains: term, mode: 'insensitive' } },
                      { lastName: { contains: term, mode: 'insensitive' } },
                      { email: { contains: term, mode: 'insensitive' } },
                    ],
                  },
                },
              ],
            },
          ],
        },
        take: 8,
        orderBy: { createdAt: 'desc' },
        include: {
          user: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
            },
          },
        },
      }),
      this.prisma.supportTicket.findMany({
        where: {
          AND: [
            ...(Object.keys(userRoleFilter).length
              ? [{ user: userRoleFilter }]
              : []),
            {
              OR: [
                { subject: { contains: term, mode: 'insensitive' } },
                { body: { contains: term, mode: 'insensitive' } },
              ],
            },
          ],
        },
        take: 8,
        orderBy: { createdAt: 'desc' },
        include: {
          user: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
            },
          },
        },
      }),
    ]);

    return { users, transactions, tickets };
  }

  async getNotifications() {
    const [refundPending, openTickets, recentFailed] = await Promise.all([
      this.prisma.transaction.count({
        where: { status: TxStatus.REFUND_PENDING },
      }),
      this.prisma.supportTicket.count({ where: { status: TicketStatus.OPEN } }),
      this.prisma.transaction.findMany({
        where: { status: TxStatus.FAILED },
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: {
          id: true,
          reference: true,
          amount: true,
          createdAt: true,
          user: { select: { firstName: true, lastName: true } },
        },
      }),
    ]);

    const items: {
      id: string;
      type: string;
      title: string;
      message: string;
      createdAt: Date;
    }[] = [];

    if (refundPending > 0) {
      items.push({
        id: 'refund-queue',
        type: 'REFUND',
        title: 'Refunds awaiting action',
        message: `${refundPending} transaction(s) in REFUND_PENDING`,
        createdAt: new Date(),
      });
    }
    if (openTickets > 0) {
      items.push({
        id: 'support-open',
        type: 'SUPPORT',
        title: 'Open support tickets',
        message: `${openTickets} ticket(s) still open`,
        createdAt: new Date(),
      });
    }
    for (const f of recentFailed) {
      items.push({
        id: `failed-${f.id}`,
        type: 'TRANSACTION',
        title: 'Failed transaction',
        message: `${displayTxnId(f.reference)} — ${f.user.firstName} ${f.user.lastName} — ₦${f.amount}`,
        createdAt: f.createdAt,
      });
    }

    return {
      unreadCount: items.length,
      items,
    };
  }

  async listUsers(params: {
    actorRole: UserRole;
    status?: UserStatus;
    search?: string;
    page?: number;
    limit?: number;
    sort?: 'createdAt' | 'updatedAt';
    order?: 'asc' | 'desc';
    role?: string;
  }) {
    const page = Math.max(1, Number(params.page ?? 1));
    const limit = Math.min(100, Math.max(1, Number(params.limit ?? 20)));
    const skip = (page - 1) * limit;

    const sort = params.sort ?? 'createdAt';
    const order = params.order ?? 'desc';

    let roleFilter: Prisma.UserWhereInput = { role: UserRole.USER };
    if (params.role?.trim()) {
      const r = params.role.trim() as UserRole;
      if (!Object.values(UserRole).includes(r)) {
        throw new BadRequestException('Invalid role filter');
      }
      if (
        params.actorRole !== UserRole.SUPER_ADMIN &&
        STAFF_ROLES.includes(r)
      ) {
        throw new ForbiddenException(
          'You do not have permission to list admin accounts',
        );
      }
      roleFilter = { role: r };
    }

    const where: Prisma.UserWhereInput = {
      ...roleFilter,
      ...(params.status ? { status: params.status } : {}),
      ...(params.search?.trim()
        ? {
            OR: [
              {
                firstName: {
                  contains: params.search.trim(),
                  mode: 'insensitive',
                },
              },
              {
                lastName: {
                  contains: params.search.trim(),
                  mode: 'insensitive',
                },
              },
              {
                email: { contains: params.search.trim(), mode: 'insensitive' },
              },
              {
                phone: { contains: params.search.trim(), mode: 'insensitive' },
              },
            ],
          }
        : {}),
    };

    const [total, users] = await Promise.all([
      this.prisma.user.count({ where }),
      this.prisma.user.findMany({
        where,
        skip,
        take: limit,
        orderBy: { [sort]: order },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          phone: true,
          role: true,
          status: true,
          isVerified: true,
          createdAt: true,
        },
      }),
    ]);

    return {
      page,
      limit,
      total,
      items: users,
    };
  }

  async assertCanMutateUser(actorRole: UserRole, targetUserId: string) {
    const target = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: { id: true, role: true },
    });
    if (!target) {
      throw new NotFoundException('User not found');
    }
    if (
      actorRole !== UserRole.SUPER_ADMIN &&
      STAFF_ROLES.includes(target.role)
    ) {
      throw new ForbiddenException(
        'Only super admins can change staff accounts',
      );
    }
    return target;
  }

  async updateUserStatus(
    actorRole: UserRole,
    userId: string,
    status: UserStatus,
  ) {
    if (!userId?.length) {
      throw new BadRequestException('Invalid userId');
    }
    await this.assertCanMutateUser(actorRole, userId);

    const user = await this.prisma.user.update({
      where: { id: userId },
      data: { status },
      select: {
        id: true,
        email: true,
        role: true,
        status: true,
        updatedAt: true,
      },
    });

    return user;
  }

  async deleteUser(actorRole: UserRole, userId: string) {
    if (!userId?.length) {
      throw new BadRequestException('Invalid userId');
    }
    await this.assertCanMutateUser(actorRole, userId);

    await this.wallet.archiveUserWallet(userId);

    await this.prisma.$transaction([
      this.prisma.otp.deleteMany({ where: { userId } }),
      this.prisma.supportTicket.deleteMany({ where: { userId } }),
      this.prisma.transaction.deleteMany({ where: { userId } }),
      this.prisma.user.delete({ where: { id: userId } }),
    ]);

    return {
      success: true,
      message: 'User deleted successfully',
    };
  }

  async listTransactions(params: {
    status?: TxStatus;
    type?: ServiceType;
    search?: string;
    page?: number;
    limit?: number;
    from?: string;
    to?: string;
  }) {
    const page = Math.max(1, Number(params.page ?? 1));
    const limit = Math.min(100, Math.max(1, Number(params.limit ?? 20)));
    const skip = (page - 1) * limit;

    const statusFilter: Prisma.TransactionWhereInput = params.status
      ? params.status === TxStatus.PENDING
        ? { status: { in: PENDING_STATUSES } }
        : params.status === TxStatus.SUCCESS
          ? { status: { in: SUCCESS_STATUSES } }
          : params.status === TxStatus.FAILED
            ? { status: { in: FAILED_STATUSES } }
            : { status: params.status }
      : {};

    const where: Prisma.TransactionWhereInput = {
      ...statusFilter,
      ...(params.type ? { type: params.type } : {}),
      ...(createdAtRange(params.from, params.to)
        ? { createdAt: createdAtRange(params.from, params.to) }
        : {}),
      ...(params.search?.trim()
        ? {
            OR: [
              {
                reference: {
                  contains: params.search.trim(),
                  mode: 'insensitive',
                },
              },
              {
                provider: {
                  contains: params.search.trim(),
                  mode: 'insensitive',
                },
              },
              {
                user: {
                  OR: [
                    {
                      firstName: {
                        contains: params.search.trim(),
                        mode: 'insensitive',
                      },
                    },
                    {
                      lastName: {
                        contains: params.search.trim(),
                        mode: 'insensitive',
                      },
                    },
                    {
                      email: {
                        contains: params.search.trim(),
                        mode: 'insensitive',
                      },
                    },
                  ],
                },
              },
            ],
          }
        : {}),
    };

    const [total, rows] = await Promise.all([
      this.prisma.transaction.count({ where }),
      this.prisma.transaction.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          user: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
            },
          },
        },
      }),
    ]);

    return {
      page,
      limit,
      total,
      items: rows.map((t) => ({
        ...t,
        displayId: displayTxnId(t.reference),
        statusLabel: mapTxStatusForUi(t.status),
        userName: capitalizeWords(`${t.user.firstName} ${t.user.lastName}`),
      })),
    };
  }

  async getTransactionById(id: string) {
    const tx = await this.prisma.transaction.findUnique({
      where: { id },
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            phone: true,
            role: true,
          },
        },
      },
    });
    if (!tx) {
      throw new NotFoundException('Transaction not found');
    }
    return {
      ...tx,
      displayId: displayTxnId(tx.reference),
      statusLabel: mapTxStatusForUi(tx.status),
      providerResponse:
        tx.failureReason ||
        tx.providerFinalStatus ||
        tx.providerInitialStatus ||
        null,
    };
  }

  async updateTransactionStatus(id: string, status: TxStatus) {
    const tx = await this.prisma.transaction.findUnique({ where: { id } });
    if (!tx) {
      throw new NotFoundException('Transaction not found');
    }
    const profitPatch = await this.profit.profitPatchForStatus(tx, status);
    return this.prisma.transaction.update({
      where: { id },
      data: { status, ...profitPatch },
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
      },
    });
  }

  async listRefundQueue(params: {
    status?: TxStatus;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, Number(params.page ?? 1));
    const limit = Math.min(100, Math.max(1, Number(params.limit ?? 20)));
    const skip = (page - 1) * limit;

    const statusFilter =
      params.status === TxStatus.REFUND_PENDING ||
      params.status === TxStatus.REFUNDED
        ? params.status
        : undefined;

    const where: Prisma.TransactionWhereInput = {
      status: statusFilter
        ? statusFilter
        : { in: [TxStatus.REFUND_PENDING, TxStatus.REFUNDED] },
    };

    const [total, items] = await Promise.all([
      this.prisma.transaction.count({ where }),
      this.prisma.transaction.findMany({
        where,
        skip,
        take: limit,
        orderBy: { updatedAt: 'desc' },
        include: {
          user: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
            },
          },
        },
      }),
    ]);

    return { page, limit, total, items };
  }

  async exportTransactionsCsv(
    res: Response,
    params: {
      status?: TxStatus;
      type?: ServiceType;
      search?: string;
      from?: string;
      to?: string;
    },
  ) {
    const where: Prisma.TransactionWhereInput = {
      ...(params.status ? { status: params.status } : {}),
      ...(params.type ? { type: params.type } : {}),
      ...(createdAtRange(params.from, params.to)
        ? { createdAt: createdAtRange(params.from, params.to) }
        : {}),
      ...(params.search?.trim()
        ? {
            OR: [
              {
                reference: {
                  contains: params.search.trim(),
                  mode: 'insensitive',
                },
              },
              {
                user: {
                  OR: [
                    {
                      firstName: {
                        contains: params.search.trim(),
                        mode: 'insensitive',
                      },
                    },
                    {
                      lastName: {
                        contains: params.search.trim(),
                        mode: 'insensitive',
                      },
                    },
                  ],
                },
              },
            ],
          }
        : {}),
    };

    const rows = await this.prisma.transaction.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 10_000,
      include: {
        user: { select: { firstName: true, lastName: true, email: true } },
      },
    });

    const esc = (v: string | number | null | undefined) => {
      const s = String(v ?? '');
      if (/[",\n]/.test(s)) {
        return `"${s.replace(/"/g, '""')}"`;
      }
      return s;
    };

    const header = [
      'Display ID',
      'Reference',
      'User',
      'Email',
      'Service',
      'Provider',
      'Amount',
      'Status',
      'Created At',
    ].join(',');

    const lines = rows.map((t) =>
      [
        esc(displayTxnId(t.reference)),
        esc(t.reference),
        esc(capitalizeWords(`${t.user.firstName} ${t.user.lastName}`)),
        esc(t.user.email),
        esc(t.type),
        esc(t.provider),
        esc(t.amount),
        esc(mapTxStatusForUi(t.status)),
        esc(formatLagosDateTime(t.createdAt)),
      ].join(','),
    );

    const csv = [header, ...lines].join('\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="transactions-export.csv"',
    );
    res.send(csv);
  }

  async ensureServiceConfigs() {
    const types = Object.values(ServiceType);
    for (const serviceType of types) {
      await this.prisma.serviceConfig.upsert({
        where: { serviceType },
        create: {
          serviceType,
          displayLabel: SERVICE_LABELS[serviceType],
          isActive: true,
        },
        update: {},
      });
    }
  }

  async listServiceConfigs() {
    await this.ensureServiceConfigs();
    return this.prisma.serviceConfig.findMany({
      orderBy: { serviceType: 'asc' },
    });
  }

  async updateServiceConfig(
    serviceType: ServiceType,
    data: { isActive?: boolean; displayLabel?: string },
  ) {
    await this.ensureServiceConfigs();
    return this.prisma.serviceConfig.update({
      where: { serviceType },
      data: {
        ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
        ...(data.displayLabel !== undefined
          ? { displayLabel: data.displayLabel }
          : {}),
      },
    });
  }

  async listSupportTickets(params: {
    actorRole: UserRole;
    status?: TicketStatus;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, Number(params.page ?? 1));
    const limit = Math.min(100, Math.max(1, Number(params.limit ?? 20)));
    const skip = (page - 1) * limit;

    const where: Prisma.SupportTicketWhereInput = {
      ...(params.status ? { status: params.status } : {}),
      ...(params.actorRole === UserRole.SUPER_ADMIN
        ? {}
        : { user: { role: UserRole.USER } }),
    };

    const [total, items] = await Promise.all([
      this.prisma.supportTicket.count({ where }),
      this.prisma.supportTicket.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          user: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
            },
          },
        },
      }),
    ]);

    return { page, limit, total, items };
  }

  async createSupportTicket(
    actorRole: UserRole,
    dto: {
      userId: string;
      subject: string;
      body: string;
    },
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: dto.userId },
      select: { id: true, role: true },
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    if (actorRole !== UserRole.SUPER_ADMIN && user.role !== UserRole.USER) {
      throw new ForbiddenException(
        'Admins may only create tickets for customers',
      );
    }
    return this.prisma.supportTicket.create({
      data: {
        userId: dto.userId,
        subject: dto.subject,
        body: dto.body,
      },
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
      },
    });
  }

  async updateTicketStatus(id: string, status: TicketStatus) {
    const t = await this.prisma.supportTicket.findUnique({ where: { id } });
    if (!t) {
      throw new NotFoundException('Ticket not found');
    }
    return this.prisma.supportTicket.update({
      where: { id },
      data: { status },
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
      },
    });
  }

  async listStaff() {
    const users = await this.prisma.user.findMany({
      where: { role: { in: STAFF_ROLES } },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        phone: true,
        role: true,
        status: true,
        createdAt: true,
        lastLoginAt: true,
      },
    });
    const emails = users.map((user) => user.email.toLowerCase());
    const invitations = emails.length
      ? await this.prisma.adminInvitation.findMany({
          where: { email: { in: emails } },
          orderBy: { createdAt: 'desc' },
          select: { email: true, status: true, expiresAt: true },
        })
      : [];
    const invitationByEmail = new Map<string, (typeof invitations)[number]>();
    for (const invitation of invitations) {
      const key = invitation.email.toLowerCase();
      if (!invitationByEmail.has(key)) {
        invitationByEmail.set(key, invitation);
      }
    }

    return users.map((user) => {
      const invitation = invitationByEmail.get(user.email.toLowerCase());
      return {
        id: user.id,
        name: `${user.firstName} ${user.lastName}`.trim(),
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        phone: user.phone,
        role: user.role,
        status: user.status,
        createdAt: user.createdAt,
        lastLogin: user.lastLoginAt,
        invitationStatus: invitation
          ? effectiveInvitationStatus(invitation)
          : null,
      };
    });
  }

  getTotalWalletBalance() {
    return this.wallet.getPlatformWalletBalance();
  }

  async createStaff(dto: CreateStaffDto) {
    const exists = await this.prisma.user.findFirst({
      where: {
        OR: [{ email: dto.email }, { phone: dto.phone }],
      },
    });
    if (exists) {
      throw new ConflictException('Email or phone already in use');
    }

    const hashed = await bcrypt.hash(dto.password, 10);
    return this.prisma.user.create({
      data: {
        firstName: dto.firstName,
        lastName: dto.lastName,
        email: dto.email,
        phone: dto.phone,
        password: hashed,
        role: UserRole.ADMIN,
        isVerified: true,
        termsAccepted: true,
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        phone: true,
        role: true,
        status: true,
        createdAt: true,
      },
    });
  }

  async updateStaffRole(actorId: string, staffId: string, role: UserRole) {
    const actor = await this.prisma.user.findUnique({
      where: { id: actorId },
      select: { role: true },
    });
    if (!actor || actor.role !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException('Only a super admin can change admin roles');
    }
    if (staffId === actorId) {
      throw new BadRequestException('You cannot change your own role');
    }
    const target = await this.prisma.user.findUnique({
      where: { id: staffId },
      select: { id: true, role: true },
    });
    if (!target) {
      throw new NotFoundException('Staff user not found');
    }
    if (!STAFF_ROLES.includes(target.role)) {
      throw new BadRequestException('Target is not an admin account');
    }
    if (!STAFF_ROLES.includes(role) || role === UserRole.USER) {
      throw new BadRequestException('Invalid staff role');
    }
    return this.prisma.user.update({
      where: { id: staffId },
      data: { role },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        role: true,
        status: true,
        updatedAt: true,
      },
    });
  }

  getAdminProfile(user: {
    id: string;
    firstName: string;
    lastName: string;
    email: string;
    phone: string;
    role: UserRole;
  }) {
    return user;
  }
}
