-- Add missing createdAt column (Prisma expects it; legacy table only had updatedAt).
ALTER TABLE "PricingMarkup"
ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Backfill createdAt from updatedAt for existing rows.
UPDATE "PricingMarkup"
SET "createdAt" = COALESCE("updatedAt", CURRENT_TIMESTAMP)
WHERE "createdAt" IS NULL;

-- Remove legacy service-level rows (empty provider) — markup is per provider now.
DELETE FROM "PricingMarkup"
WHERE TRIM("provider") = '';

-- Keep the most recently updated row when case-variant duplicates exist.
DELETE FROM "PricingMarkup" AS older
USING "PricingMarkup" AS newer
WHERE older."serviceType" = newer."serviceType"
  AND LOWER(TRIM(older."provider")) = LOWER(TRIM(newer."provider"))
  AND older.id <> newer.id
  AND older."updatedAt" < newer."updatedAt";

-- Normalize provider slugs so MTN/mtn/Airtel map consistently.
UPDATE "PricingMarkup"
SET "provider" = LOWER(TRIM("provider"))
WHERE "provider" IS NOT NULL;
