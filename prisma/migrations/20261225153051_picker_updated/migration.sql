/*
  Warnings:

  - You are about to drop the `_OrderToPicker` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropForeignKey
ALTER TABLE "_OrderToPicker" DROP CONSTRAINT "_OrderToPicker_A_fkey";

-- DropForeignKey
ALTER TABLE "_OrderToPicker" DROP CONSTRAINT "_OrderToPicker_B_fkey";

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "pickerEmail" TEXT,
ADD COLUMN     "pickerId" TEXT,
ADD COLUMN     "pickerName" TEXT,
ADD COLUMN     "pickerPhone" TEXT,
ADD COLUMN     "pickupCode" TEXT,
ADD COLUMN     "pickupCodeAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "pickupCodeUsedAt" TIMESTAMP(3);

-- DropTable
DROP TABLE "_OrderToPicker";

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_pickerId_fkey" FOREIGN KEY ("pickerId") REFERENCES "Picker"("id") ON DELETE SET NULL ON UPDATE CASCADE;
