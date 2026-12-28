-- CreateEnum
CREATE TYPE "UtilityProviderType" AS ENUM ('TOPUPBOX', 'VTUGATE');

-- CreateTable
CREATE TABLE "ProviderSetting" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "activeProvider" "UtilityProviderType" NOT NULL DEFAULT 'TOPUPBOX',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderSetting_pkey" PRIMARY KEY ("id")
);

-- Seed default provider
INSERT INTO "ProviderSetting" ("id", "activeProvider", "updatedAt")
VALUES ('default', 'TOPUPBOX', CURRENT_TIMESTAMP);
