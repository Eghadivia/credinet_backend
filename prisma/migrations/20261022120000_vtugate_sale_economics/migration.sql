-- VTUGATE face value and the commission VTUGATE actually credited.
-- Nullable so historical purchases stay valid.
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "faceValue" DOUBLE PRECISION;
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "providerCommission" DOUBLE PRECISION;
