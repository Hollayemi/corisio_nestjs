/*
  Warnings:

  - You are about to drop the column `geog` on the `StoreAddress` table. All the data in the column will be lost.
  - You are about to drop the column `geog` on the `StoreLocation` table. All the data in the column will be lost.

*/
-- CreateEnum
CREATE TYPE "ProductModeration" AS ENUM ('IMMEDIATE', 'MODERATED');

-- AlterEnum
ALTER TYPE "CustomerStatus" ADD VALUE 'BLOCKED';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ProductStatus" ADD VALUE 'PENDING_REVIEW';
ALTER TYPE "ProductStatus" ADD VALUE 'REJECTED';
ALTER TYPE "ProductStatus" ADD VALUE 'SUSPENDED';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "Role" ADD VALUE 'ADMIN';
ALTER TYPE "Role" ADD VALUE 'FINANCE';
ALTER TYPE "Role" ADD VALUE 'MODERATOR';

-- AlterEnum
ALTER TYPE "StoreStatus" ADD VALUE 'REJECTED';

-- DropIndex
DROP INDEX "StoreAddress_geog_idx";

-- DropIndex
DROP INDEX "StoreLocation_geog_idx";

-- AlterTable
ALTER TABLE "AuditLog" ADD COLUMN     "reason" TEXT;

-- AlterTable
ALTER TABLE "Category" ADD COLUMN     "parentId" TEXT;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "commissionAmount" DECIMAL(12,2),
ADD COLUMN     "commissionRate" DECIMAL(5,2);

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "moderationReason" TEXT;

-- AlterTable
ALTER TABLE "Store" ADD COLUMN     "statusChangedAt" TIMESTAMP(3),
ADD COLUMN     "statusReason" TEXT,
ADD COLUMN     "suspendedViaOwner" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "StoreAddress" DROP COLUMN "geog";

-- AlterTable
ALTER TABLE "StoreLocation" DROP COLUMN "geog";

-- CreateTable
CREATE TABLE "PlatformSettings" (
    "id" TEXT NOT NULL DEFAULT 'platform',
    "commissionPercent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "productModeration" "ProductModeration" NOT NULL DEFAULT 'IMMEDIATE',
    "fulfilmentMethods" "DeliveryType"[] DEFAULT ARRAY['DELIVERY', 'PICKUP']::"DeliveryType"[],
    "minWithdrawal" DECIMAL(12,2),
    "currency" TEXT NOT NULL DEFAULT 'NGN',
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlatformSettings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Category_parentId_idx" ON "Category"("parentId");

-- CreateIndex
CREATE INDEX "Payment_createdAt_idx" ON "Payment"("createdAt");

-- CreateIndex
CREATE INDEX "User_createdAt_idx" ON "User"("createdAt");

-- AddForeignKey
ALTER TABLE "Category" ADD CONSTRAINT "Category_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Category"("id") ON DELETE SET NULL ON UPDATE CASCADE;
