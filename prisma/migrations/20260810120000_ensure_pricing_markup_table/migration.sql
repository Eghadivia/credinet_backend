-- Ensure PricingMarkup exists with per-provider markup support.
CREATE TABLE IF NOT EXISTS "PricingMarkup" (
    "id" TEXT NOT NULL,
    "serviceType" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT '',
    "markupPercent" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PricingMarkup_pkey" PRIMARY KEY ("id")
);

-- Add provider column when upgrading an older table.
ALTER TABLE "PricingMarkup" ADD COLUMN IF NOT EXISTS "provider" TEXT NOT NULL DEFAULT '';

-- Remove legacy single-service-type unique index.
DROP INDEX IF EXISTS "PricingMarkup_serviceType_key";

-- Composite unique: one markup per service type + provider.
CREATE UNIQUE INDEX IF NOT EXISTS "PricingMarkup_serviceType_provider_key"
ON "PricingMarkup"("serviceType", "provider");

-- Drop default after backfill (safe if already dropped).
ALTER TABLE "PricingMarkup" ALTER COLUMN "provider" DROP DEFAULT;
