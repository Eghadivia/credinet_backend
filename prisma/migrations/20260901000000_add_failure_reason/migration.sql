-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "failureReason" TEXT;
