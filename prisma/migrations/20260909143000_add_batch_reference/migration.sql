-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "batchReference" TEXT;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Transaction_batchReference_idx" ON "Transaction"("batchReference");
