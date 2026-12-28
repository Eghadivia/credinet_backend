-- Add provider column
ALTER TABLE "PricingMarkup"
ADD COLUMN "provider" TEXT NOT NULL DEFAULT '';

-- Remove old unique constraint on serviceType
DROP INDEX IF EXISTS "PricingMarkup_serviceType_key";

-- Add new composite unique constraint
CREATE UNIQUE INDEX "PricingMarkup_serviceType_provider_key"
ON "PricingMarkup"("serviceType", "provider");

-- Remove default after existing rows have been handled
ALTER TABLE "PricingMarkup"
ALTER COLUMN "provider" DROP DEFAULT;

