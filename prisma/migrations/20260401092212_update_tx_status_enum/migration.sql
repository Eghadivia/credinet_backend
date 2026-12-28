/*
  Warnings:

  - The values [REFUNDED] on the enum `TxStatus` will be removed. If these variants are still used in the database, this will fail.

*/
-- AlterEnum
BEGIN;
CREATE TYPE "TxStatus_new" AS ENUM ('INITIATED', 'PENDING_PAYMENT', 'PAID', 'PROCESSING', 'SUCCESS', 'FAILED', 'PENDING');
ALTER TABLE "Transaction" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "Transaction" ALTER COLUMN "status" TYPE "TxStatus_new" USING ("status"::text::"TxStatus_new");
ALTER TYPE "TxStatus" RENAME TO "TxStatus_old";
ALTER TYPE "TxStatus_new" RENAME TO "TxStatus";
DROP TYPE "TxStatus_old";
ALTER TABLE "Transaction" ALTER COLUMN "status" SET DEFAULT 'INITIATED';
COMMIT;
