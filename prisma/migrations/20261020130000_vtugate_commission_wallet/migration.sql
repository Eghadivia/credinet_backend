-- VTUGATE commission for Data, Cable TV, and Education.
-- New columns are nullable or defaulted so historical rows stay valid.

ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "faceValue" DOUBLE PRECISION;
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "originalPrice" DOUBLE PRECISION;
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "expectedCommission" DOUBLE PRECISION;
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "actualCommission" DOUBLE PRECISION;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'CommissionStatus') THEN
    CREATE TYPE "CommissionStatus" AS ENUM ('PENDING', 'CREDITED', 'FAILED', 'NONE');
  END IF;
END $$;

ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "commissionStatus" "CommissionStatus";

ALTER TABLE "Wallet" ADD COLUMN IF NOT EXISTS "commissionBalance" DECIMAL(18,2) NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'CommissionLedgerType') THEN
    CREATE TYPE "CommissionLedgerType" AS ENUM ('CREDIT', 'REVERSAL');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "CommissionLedger" (
  "id" TEXT NOT NULL,
  "walletId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "transactionId" TEXT NOT NULL,
  "type" "CommissionLedgerType" NOT NULL,
  "amount" DECIMAL(18,2) NOT NULL,
  "balanceAfter" DECIMAL(18,2) NOT NULL,
  "providerTransactionId" TEXT,
  "note" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CommissionLedger_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CommissionLedger_transactionId_type_key"
  ON "CommissionLedger"("transactionId", "type");

CREATE INDEX IF NOT EXISTS "CommissionLedger_userId_createdAt_idx"
  ON "CommissionLedger"("userId", "createdAt");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'CommissionLedger_walletId_fkey'
  ) THEN
    ALTER TABLE "CommissionLedger"
      ADD CONSTRAINT "CommissionLedger_walletId_fkey"
      FOREIGN KEY ("walletId") REFERENCES "Wallet"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
