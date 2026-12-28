import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma, ServiceType, TxStatus } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { PricingMarkupService } from 'src/pricing/pricing-markup.service';
import { storedResaleSnapshot } from 'src/pricing/vtugate-sale-pricing';
import {
  buildProfitSnapshot,
  clearedProfitPatch,
  HISTORICAL_MARKUP_FULFILLMENT_TYPES,
  isProfitPeriod,
  PROFIT_SERVICE_TYPES,
  realizedProfitPatch,
  resolveProfitRange,
  type ProfitPeriod,
} from 'src/pricing/profit-snapshot';

const SERVICE_LABELS: Record<string, string> = {
  AIRTIME: 'Airtime',
  DATA: 'Data',
  CABLE: 'Cable TV',
  ELECTRICITY: 'Electricity',
  EDUCATION: 'Education',
};

const NON_REALIZED: TxStatus[] = [
  TxStatus.FAILED,
  TxStatus.REFUNDED,
  TxStatus.CANCELLED,
  TxStatus.EXPIRED,
  TxStatus.REFUND_PENDING,
];

export type ProfitQuery = {
  period?: string;
  from?: string;
  to?: string;
  serviceType?: string;
  provider?: string;
  groupBy?: string;
  page?: number;
  limit?: number;
};

@Injectable()
export class AdminProfitService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pricingMarkup: PricingMarkupService,
  ) {}

  async getSummary() {
    await this.backfillMissingSnapshots();
    const now = new Date();
    const today = resolveProfitRange('today', { now });
    const week = resolveProfitRange('week', { now });
    const month = resolveProfitRange('month', { now });
    const year = resolveProfitRange('year', { now });

    const [totals, todayRow, weekRow, monthRow, yearRow] = await Promise.all([
      this.aggregate({}),
      this.aggregate({ from: today.from, to: today.to }),
      this.aggregate({ from: week.from, to: week.to }),
      this.aggregate({ from: month.from, to: month.to }),
      this.aggregate({ from: year.from, to: year.to }),
    ]);

    return {
      timezone: 'Africa/Lagos',
      today: todayRow.profitAmount,
      week: weekRow.profitAmount,
      month: monthRow.profitAmount,
      year: yearRow.profitAmount,
      total: totals.profitAmount,
      transactionCount: totals.transactionCount,
      customerAmount: totals.customerAmount,
      providerAmount: totals.providerAmount,
      profitAmount: totals.profitAmount,
    };
  }

  async getHistory(query: ProfitQuery) {
    await this.backfillMissingSnapshots();
    const where = this.whereFor(query);
    const page = Math.max(1, Number(query.page ?? 1) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit ?? 20) || 20));
    const skip = (page - 1) * limit;

    const [total, rows, totals] = await Promise.all([
      this.prisma.transaction.count({ where }),
      this.prisma.transaction.findMany({
        where,
        skip,
        take: limit,
        orderBy: [{ completedAt: 'desc' }, { createdAt: 'desc' }],
        include: {
          user: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
        },
      }),
      this.aggregate(this.rangeOf(query), this.filtersOf(query)),
    ]);

    return {
      timezone: 'Africa/Lagos',
      page,
      limit,
      total,
      totals,
      items: rows.map((row) => this.toHistoryItem(row)),
    };
  }

  async getRange(query: ProfitQuery) {
    await this.backfillMissingSnapshots();
    const totals = await this.aggregate(this.rangeOf(query), this.filtersOf(query));
    return {
      timezone: 'Africa/Lagos',
      period: this.periodOf(query),
      ...totals,
    };
  }

  async getGrouped(query: ProfitQuery) {
    await this.backfillMissingSnapshots();
    const groupBy = query.groupBy === 'month' || query.groupBy === 'year' ? query.groupBy : 'day';
    const where = this.whereFor(query);
    const trunc = groupBy === 'year' ? 'year' : groupBy === 'month' ? 'month' : 'day';

    const rows = await this.prisma.$queryRaw<
      { bucket: Date; profitAmount: number; customerAmount: number; providerAmount: number; transactionCount: number }[]
    >(Prisma.sql`
      SELECT date_trunc(${trunc}, COALESCE("completedAt", "createdAt") AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Lagos') AS bucket,
             COALESCE(SUM("profitAmount"), 0)::float AS "profitAmount",
             COALESCE(SUM(amount), 0)::float AS "customerAmount",
             COALESCE(SUM("providerAmount"), 0)::float AS "providerAmount",
             COUNT(*)::int AS "transactionCount"
      FROM "Transaction"
      WHERE ${this.sqlWhere(where)}
      GROUP BY 1
      ORDER BY 1 ASC
    `);

    return {
      timezone: 'Africa/Lagos',
      groupBy,
      items: rows.map((row) => ({
        bucket: row.bucket,
        profitAmount: Number(row.profitAmount) || 0,
        customerAmount: Number(row.customerAmount) || 0,
        providerAmount: Number(row.providerAmount) || 0,
        transactionCount: Number(row.transactionCount) || 0,
      })),
    };
  }

  async getByService(query: ProfitQuery) {
    await this.backfillMissingSnapshots();
    const where = this.whereFor(query);
    const rows = await this.prisma.transaction.groupBy({
      by: ['type'],
      where,
      _sum: { profitAmount: true, amount: true, providerAmount: true },
      _count: { _all: true },
    });

    const items = PROFIT_SERVICE_TYPES.map((type) => {
      const row = rows.find((entry) => entry.type === type);
      return {
        serviceType: type,
        label: SERVICE_LABELS[type],
        transactionCount: row?._count._all ?? 0,
        customerAmount: Number(row?._sum.amount ?? 0),
        providerAmount: Number(row?._sum.providerAmount ?? 0),
        profitAmount: Number(row?._sum.profitAmount ?? 0),
      };
    }).filter((row) => !query.serviceType || row.serviceType === query.serviceType);

    return { timezone: 'Africa/Lagos', items };
  }

  async listProviders(serviceType?: string) {
    const type = this.parseService(serviceType);
    const rows = await this.prisma.transaction.findMany({
      where: {
        status: TxStatus.SUCCESS,
        type: type ?? { in: [...PROFIT_SERVICE_TYPES] },
        provider: { not: '' },
      },
      distinct: ['provider'],
      select: { provider: true },
      orderBy: { provider: 'asc' },
      take: 200,
    });
    return { providers: rows.map((row) => row.provider).filter(Boolean) };
  }

  /**
   * Status changes made outside fulfillment (admin override).
   * Does not touch the wallet.
   */
  async profitPatchForStatus(
    tx: {
      type: ServiceType;
      provider: string;
      amount: number;
      completedAt: Date | null;
      providerAmount?: number | null;
      markupPercent?: number | null;
    },
    status: TxStatus,
  ) {
    if (status === TxStatus.SUCCESS) {
      const stored = storedResaleSnapshot(tx);
      if (stored) {
        return realizedProfitPatch(stored, tx.completedAt ?? new Date());
      }
      const snapshot = await this.pricingMarkup.quotePurchase(
        tx.type,
        tx.provider,
        Number(tx.amount),
      );
      return realizedProfitPatch(snapshot, tx.completedAt ?? new Date());
    }
    if (NON_REALIZED.includes(status)) {
      return clearedProfitPatch();
    }
    return {};
  }

  private async aggregate(
    range: { from?: Date | null; to?: Date | null },
    filters?: { serviceType?: ServiceType; provider?: string },
  ) {
    const where = this.realizedWhere(range, filters);
    const [agg, count] = await Promise.all([
      this.prisma.transaction.aggregate({
        where,
        _sum: { profitAmount: true, amount: true, providerAmount: true },
      }),
      this.prisma.transaction.count({ where }),
    ]);
    return {
      transactionCount: count,
      customerAmount: Number(agg._sum.amount ?? 0),
      providerAmount: Number(agg._sum.providerAmount ?? 0),
      profitAmount: Number(agg._sum.profitAmount ?? 0),
    };
  }

  private realizedWhere(
    range: { from?: Date | null; to?: Date | null },
    filters?: { serviceType?: ServiceType; provider?: string },
  ): Prisma.TransactionWhereInput {
    const occurred: Prisma.DateTimeFilter = {};
    if (range.from) occurred.gte = range.from;
    if (range.to) occurred.lt = range.to;
    const hasRange = Boolean(range.from || range.to);

    return {
      status: TxStatus.SUCCESS,
      type: filters?.serviceType ?? { in: [...PROFIT_SERVICE_TYPES] },
      ...(filters?.provider
        ? { provider: { equals: filters.provider, mode: 'insensitive' } }
        : {}),
      ...(hasRange
        ? {
            OR: [
              { completedAt: occurred },
              { completedAt: null, createdAt: occurred },
            ],
          }
        : {}),
    };
  }

  private whereFor(query: ProfitQuery): Prisma.TransactionWhereInput {
    return this.realizedWhere(this.rangeOf(query), this.filtersOf(query));
  }

  private filtersOf(query: ProfitQuery) {
    return {
      serviceType: this.parseService(query.serviceType) ?? undefined,
      provider: query.provider?.trim() || undefined,
    };
  }

  private rangeOf(query: ProfitQuery) {
    const period = this.periodOf(query);
    if (period === 'custom' && (!query.from || !query.to)) {
      throw new BadRequestException('Custom range requires from and to dates (YYYY-MM-DD)');
    }
    const range = resolveProfitRange(period, { from: query.from, to: query.to });
    if (period === 'custom' && (!range.from || !range.to)) {
      throw new BadRequestException('Invalid custom date range');
    }
    return range;
  }

  private periodOf(query: ProfitQuery): ProfitPeriod {
    const period = (query.period || 'all').trim();
    if (!isProfitPeriod(period)) {
      throw new BadRequestException('Unknown profit period');
    }
    return period;
  }

  private parseService(value?: string): ServiceType | null {
    if (!value || value === 'all') {
      return null;
    }
    const upper = value.trim().toUpperCase();
    if (!(PROFIT_SERVICE_TYPES as readonly string[]).includes(upper)) {
      throw new BadRequestException('Unknown service type');
    }
    return upper as ServiceType;
  }

  private toHistoryItem(row: {
    id: string;
    reference: string;
    createdAt: Date;
    completedAt: Date | null;
    type: ServiceType;
    provider: string;
    amount: number;
    providerAmount: number | null;
    markupPercent: number | null;
    profitAmount: number | null;
    status: TxStatus;
    user: { id: string; firstName: string; lastName: string; email: string };
  }) {
    const tail = row.reference.replace(/\W/g, '').slice(-6).toUpperCase();
    return {
      id: row.id,
      transactionId: `TXN-${tail || row.reference.slice(0, 6)}`,
      reference: row.reference,
      createdAt: row.createdAt,
      completedAt: row.completedAt,
      userId: row.user.id,
      userName: `${row.user.firstName} ${row.user.lastName}`.trim(),
      userEmail: row.user.email,
      serviceType: row.type,
      serviceLabel: SERVICE_LABELS[row.type] ?? row.type,
      provider: row.provider,
      customerAmount: Number(row.amount) || 0,
      providerAmount: Number(row.providerAmount ?? row.amount) || 0,
      markupPercent: Number(row.markupPercent ?? 0) || 0,
      profitAmount: Number(row.profitAmount ?? 0) || 0,
      status: row.status,
      statusLabel: 'Successful',
    };
  }

  /**
   * Older successful purchases have no snapshot.
   * Data and cable already sent the unmarked amount, so reverse the configured percent.
   * Other services sent the full customer amount, so historical profit is zero.
   */
  private async backfillMissingSnapshots() {
    const rows = await this.prisma.transaction.findMany({
      where: {
        status: TxStatus.SUCCESS,
        profitAmount: null,
        type: { in: [...PROFIT_SERVICE_TYPES] },
      },
      select: {
        id: true,
        type: true,
        provider: true,
        amount: true,
        completedAt: true,
        updatedAt: true,
        createdAt: true,
      },
      take: 300,
      orderBy: { createdAt: 'asc' },
    });

    for (const row of rows) {
      const historicallyMarked = (
        HISTORICAL_MARKUP_FULFILLMENT_TYPES as readonly string[]
      ).includes(row.type);
      const percent = historicallyMarked
        ? await this.pricingMarkup.getMarkupPercent(row.type, row.provider)
        : 0;
      const snapshot = buildProfitSnapshot(Number(row.amount), percent);
      await this.prisma.transaction.updateMany({
        where: { id: row.id, status: TxStatus.SUCCESS, profitAmount: null },
        data: realizedProfitPatch(
          snapshot,
          row.completedAt ?? row.updatedAt ?? row.createdAt,
        ),
      });
    }
  }

  private sqlWhere(where: Prisma.TransactionWhereInput): Prisma.Sql {
    const parts: Prisma.Sql[] = [Prisma.sql`status = 'SUCCESS'`];
    const type = where.type;
    if (type && typeof type === 'object' && 'in' in type && Array.isArray(type.in)) {
      parts.push(
        Prisma.sql`type::text IN (${Prisma.join(type.in.map((value) => Prisma.sql`${String(value)}`))})`,
      );
    } else if (typeof type === 'string') {
      parts.push(Prisma.sql`type::text = ${type}`);
    }

    if (where.provider && typeof where.provider === 'object' && 'equals' in where.provider) {
      parts.push(Prisma.sql`LOWER(provider) = LOWER(${String(where.provider.equals)})`);
    }

    const range = Array.isArray(where.OR) ? where.OR : [];
    if (range.length) {
      const completed = range[0] as { completedAt?: { gte?: Date; lt?: Date } };
      const created = range[1] as { createdAt?: { gte?: Date; lt?: Date } };
      const gte = completed.completedAt?.gte ?? created.createdAt?.gte;
      const lt = completed.completedAt?.lt ?? created.createdAt?.lt;
      const completedParts: Prisma.Sql[] = [Prisma.sql`"completedAt" IS NOT NULL`];
      const createdParts: Prisma.Sql[] = [Prisma.sql`"completedAt" IS NULL`];
      if (gte) {
        completedParts.push(Prisma.sql`"completedAt" >= ${gte}`);
        createdParts.push(Prisma.sql`"createdAt" >= ${gte}`);
      }
      if (lt) {
        completedParts.push(Prisma.sql`"completedAt" < ${lt}`);
        createdParts.push(Prisma.sql`"createdAt" < ${lt}`);
      }
      parts.push(
        Prisma.sql`((${Prisma.join(completedParts, ' AND ')}) OR (${Prisma.join(createdParts, ' AND ')}))`,
      );
    }

    return Prisma.join(parts, ' AND ');
  }
}
