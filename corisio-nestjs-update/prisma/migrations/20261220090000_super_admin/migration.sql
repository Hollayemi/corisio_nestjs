-- Platform admin (/super-admin) support.
-- NOTE: new enum values are added but not used in this migration (Postgres rule).

-- AlterEnum
ALTER TYPE "Role" ADD VALUE 'ADMIN';
ALTER TYPE "Role" ADD VALUE 'FINANCE';
ALTER TYPE "Role" ADD VALUE 'MODERATOR';

-- AlterEnum
ALTER TYPE "StoreStatus" ADD VALUE 'REJECTED';

-- AlterEnum
ALTER TYPE "CustomerStatus" ADD VALUE 'BLOCKED';

-- AlterEnum
ALTER TYPE "ProductStatus" ADD VALUE 'PENDING_REVIEW';
ALTER TYPE "ProductStatus" ADD VALUE 'REJECTED';
ALTER TYPE "ProductStatus" ADD VALUE 'SUSPENDED';

-- CreateEnum
CREATE TYPE "ProductModeration" AS ENUM ('IMMEDIATE', 'MODERATED');

-- AlterTable
ALTER TABLE "Store" ADD COLUMN     "statusReason" TEXT,
ADD COLUMN     "statusChangedAt" TIMESTAMP(3),
ADD COLUMN     "suspendedViaOwner" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "moderationReason" TEXT;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "commissionRate" DECIMAL(5,2),
ADD COLUMN     "commissionAmount" DECIMAL(12,2);

-- AlterTable
ALTER TABLE "Category" ADD COLUMN     "parentId" TEXT;

-- AlterTable
ALTER TABLE "AuditLog" ADD COLUMN     "reason" TEXT;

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
