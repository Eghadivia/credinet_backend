import { PrismaService } from 'src/prisma/prisma.service';

function errorText(err: unknown): string {
  try {
    return JSON.stringify(err, Object.getOwnPropertyNames(err as object));
  } catch {
    return String((err as any)?.message ?? err);
  }
}

function isMissingTxStatusEnum(err: unknown): boolean {
  const msg = errorText(err);
  // Match with or without backslash-escaped quotes from Prisma/Postgres wrappers.
  return (
    (/invalid input value for enum/i.test(msg) && /TxStatus/i.test(msg)) ||
    (/22P02/i.test(msg) && /TxStatus/i.test(msg))
  );
}

/**
 * Production DBs may lack CANCELLED/EXPIRED on TxStatus.
 * Retry those writes as FAILED so cron/history do not 500.
 * Proper fix: ALTER TYPE "TxStatus" ADD VALUE 'CANCELLED'/'EXPIRED' as DB owner.
 */
export async function writeTxStatus(
  prisma: PrismaService,
  args: {
    where: Record<string, unknown>;
    data: Record<string, unknown>;
    many?: boolean;
  },
) {
  const preferred = String(args.data.status ?? '');
  const run = (status: string) =>
    args.many
      ? prisma.transaction.updateMany({
          where: args.where as any,
          data: { ...args.data, status } as any,
        })
      : prisma.transaction.update({
          where: args.where as any,
          data: { ...args.data, status } as any,
        });

  try {
    await run(preferred);
  } catch (err) {
    if (isMissingTxStatusEnum(err) && preferred && preferred !== 'FAILED') {
      console.warn(
        `[writeTxStatus] TxStatus enum missing "${preferred}" — falling back to FAILED. Run ALTER TYPE on RDS as postgres owner.`,
      );
      try {
        await run('FAILED');
        return;
      } catch (fallbackErr) {
        console.error(
          '[writeTxStatus] FAILED fallback also failed',
          fallbackErr,
        );
        throw fallbackErr;
      }
    }
    throw err;
  }
}
