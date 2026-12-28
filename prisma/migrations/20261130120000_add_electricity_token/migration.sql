-- Store prepaid electricity token separately alongside units on Transaction
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "token" TEXT;
