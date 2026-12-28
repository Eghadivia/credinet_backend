-- Additive provider follow-up fields. Existing rows stay awaitingProviderFinal = false.
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "providerTransactionId" TEXT;
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "providerInitialStatus" TEXT;
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "providerFinalStatus" TEXT;
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "providerCheckedAt" TIMESTAMP(3);
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "awaitingProviderFinal" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS "Transaction_awaitingProviderFinal_createdAt_idx"
  ON "Transaction" ("awaitingProviderFinal", "createdAt");
