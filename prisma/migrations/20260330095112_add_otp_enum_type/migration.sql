/*
  Warnings:

  - The `type` column on the `Otp` table would be dropped and recreated. This will lead to data loss if there is data in the column.

*/
-- CreateEnum
CREATE TYPE "OtpType" AS ENUM ('REGISTER', 'RESET');

-- AlterTable
ALTER TABLE "Otp" DROP COLUMN "type",
ADD COLUMN     "type" "OtpType" NOT NULL DEFAULT 'REGISTER';
