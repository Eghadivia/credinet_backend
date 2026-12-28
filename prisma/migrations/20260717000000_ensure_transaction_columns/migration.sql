-- Ensure production DBs that missed earlier migrations still have Transaction columns
-- and the EDUCATION service type. Safe to re-run (idempotent).

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_enum e
    JOIN pg_type t ON e.enumtypid = t.oid
    WHERE t.typname = 'ServiceType'
      AND e.enumlabel = 'EDUCATION'
  ) THEN
    ALTER TYPE "ServiceType" ADD VALUE 'EDUCATION';
  END IF;
END $$;

ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "serviceId" TEXT;
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "quantity" INTEGER;
