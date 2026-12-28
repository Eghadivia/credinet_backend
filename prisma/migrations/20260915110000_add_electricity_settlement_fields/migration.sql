-- Electricity settlement / meter identity fields for receipts and success UI
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "serviceAddress" TEXT;
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "meterCustomerName" TEXT;
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "paymentUsedFor" TEXT;
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "debtBefore" DOUBLE PRECISION;
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "debtRemaining" DOUBLE PRECISION;
