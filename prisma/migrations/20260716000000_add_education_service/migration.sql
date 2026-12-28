-- AlterEnum
ALTER TYPE "ServiceType" ADD VALUE 'EDUCATION';

-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "quantity" INTEGER;
