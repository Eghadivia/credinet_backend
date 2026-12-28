-- Funding isolation: permanent funding-event record, wallet ref ownership,
-- and auditable funding reversals. Additive only: no rows are deleted and no
-- balances change.

ALTER TYPE "WalletLedgerType" ADD VALUE IF NOT EXISTS 'DEBIT_FUND_REVERSAL';

CREATE TYPE "FundingRefOrigin" AS ENUM ('ISSUED', 'RECOVERED', 'VERIFIED');
CREATE TYPE "PaymentEnvironment" AS ENUM ('DEVELOPMENT', 'PRODUCTION', 'LEGACY');
CREATE TYPE "FundingEventStatus" AS ENUM ('CREDITED', 'QUARANTINED', 'FOREIGN', 'REJECTED', 'REVERSED');
CREATE TYPE "FundingEventSource" AS ENUM ('WEBHOOK', 'RECONCILE', 'LEDGER_BACKFILL');

-- Wallet ref ownership.
ALTER TABLE "Wallet" ADD COLUMN "externalRefOrigin" "FundingRefOrigin" NOT NULL DEFAULT 'ISSUED';
ALTER TABLE "Wallet" ADD COLUMN "externalRefLinkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- A ref equal to the user id was created by this database for this user.
-- Anything else was recovered from VTUGate and its ownership is unproven.
UPDATE "Wallet"
SET "externalRefOrigin" = CASE WHEN "externalRef" = "userId" THEN 'ISSUED'::"FundingRefOrigin" ELSE 'RECOVERED'::"FundingRefOrigin" END,
    "externalRefLinkedAt" = "createdAt";

-- Reversal link.
ALTER TABLE "WalletLedger" ADD COLUMN "reversesLedgerId" TEXT;
CREATE UNIQUE INDEX "WalletLedger_reversesLedgerId_key" ON "WalletLedger"("reversesLedgerId");

-- Permanent funding events.
CREATE TABLE "FundingEvent" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerRef" TEXT NOT NULL,
    "environment" "PaymentEnvironment" NOT NULL,
    "status" "FundingEventStatus" NOT NULL,
    "source" "FundingEventSource" NOT NULL,
    "reason" TEXT,
    "externalRef" TEXT,
    "amount" DECIMAL(18,2) NOT NULL,
    "receivingAccount" TEXT,
    "providerDate" TIMESTAMP(3),
    "walletId" TEXT,
    "userId" TEXT,
    "ledgerId" TEXT,
    "reversalLedgerId" TEXT,
    "merchantEmail" TEXT,
    "payload" JSONB,
    "resolvedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FundingEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "FundingEvent_provider_providerRef_key" ON "FundingEvent"("provider", "providerRef");
CREATE UNIQUE INDEX "FundingEvent_ledgerId_key" ON "FundingEvent"("ledgerId");
CREATE UNIQUE INDEX "FundingEvent_reversalLedgerId_key" ON "FundingEvent"("reversalLedgerId");
CREATE INDEX "FundingEvent_status_createdAt_idx" ON "FundingEvent"("status", "createdAt");
CREATE INDEX "FundingEvent_externalRef_idx" ON "FundingEvent"("externalRef");
CREATE INDEX "FundingEvent_userId_idx" ON "FundingEvent"("userId");

-- Every provider reference already credited stays credited exactly once,
-- even if its wallet is later deleted.
INSERT INTO "FundingEvent" (
    "id", "provider", "providerRef", "environment", "status", "source", "reason",
    "externalRef", "amount", "walletId", "userId", "ledgerId", "createdAt", "updatedAt"
)
SELECT
    md5(l."id" || 'funding-backfill')::uuid::text,
    'vtugate',
    l."vtugateEventRef",
    'LEGACY',
    'CREDITED',
    'LEDGER_BACKFILL',
    'Backfilled from WalletLedger',
    w."externalRef",
    l."amount",
    l."walletId",
    l."userId",
    l."id",
    l."createdAt",
    CURRENT_TIMESTAMP
FROM "WalletLedger" l
JOIN "Wallet" w ON w."id" = l."walletId"
WHERE l."vtugateEventRef" IS NOT NULL
  AND l."type" = 'CREDIT_FUND'
ON CONFLICT ("provider", "providerRef") DO NOTHING;
