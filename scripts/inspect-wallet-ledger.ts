import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const ids = [
  'be722cab-3133-4508-a60f-e3414b719526',
  'f6ed38cb-2ebf-4c9c-86e7-7c863924b1ca',
  '99a7119b-ffa7-4eb4-913a-e14a09e500ef',
  '7044365e-d5f0-4545-ae41-c960d091128e',
  '39c436e0-7d45-40c5-8c80-1f82b62eafb2',
  '2da1d771-2781-4ab8-b16c-ae20cd73329c',
];

async function main() {
  const txs = await prisma.transaction.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      reference: true,
      type: true,
      amount: true,
      status: true,
      failureReason: true,
      profitAmount: true,
    },
  });
  console.log(JSON.stringify(txs, null, 2));
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
