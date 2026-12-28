-- Snapshot of provider cost and markup on the original transaction.
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "providerAmount" DOUBLE PRECISION;
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "markupPercent" DOUBLE PRECISION;
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "profitAmount" DOUBLE PRECISION;
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "completedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "Transaction_status_completedAt_idx" ON "Transaction"("status", "completedAt");
CREATE INDEX IF NOT EXISTS "Transaction_type_status_completedAt_idx" ON "Transaction"("type", "status", "completedAt");
CREATE INDEX IF NOT EXISTS "Transaction_status_type_provider_idx" ON "Transaction"("status", "type", "provider");
