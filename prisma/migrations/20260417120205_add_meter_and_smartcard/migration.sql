-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN     "meterNumber" TEXT,
ADD COLUMN     "smartcard" TEXT,
ALTER COLUMN "phone" DROP NOT NULL;
