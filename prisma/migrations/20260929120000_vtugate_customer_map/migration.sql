-- CreateTable
CREATE TABLE IF NOT EXISTS "VtugateCustomerMap" (
    "bvnHash" TEXT NOT NULL,
    "externalRef" TEXT NOT NULL,
    "accounts" JSONB NOT NULL DEFAULT '[]',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VtugateCustomerMap_pkey" PRIMARY KEY ("bvnHash")
);
