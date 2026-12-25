/*
  Warnings:

  - You are about to drop the column `pickerEmail` on the `Order` table. All the data in the column will be lost.
  - You are about to drop the column `pickerId` on the `Order` table. All the data in the column will be lost.
  - You are about to drop the column `pickerName` on the `Order` table. All the data in the column will be lost.
  - You are about to drop the column `pickerPhone` on the `Order` table. All the data in the column will be lost.
  - You are about to drop the column `pickupCode` on the `Order` table. All the data in the column will be lost.
  - You are about to drop the column `pickupCodeAttempts` on the `Order` table. All the data in the column will be lost.
  - You are about to drop the column `pickupCodeUsedAt` on the `Order` table. All the data in the column will be lost.

*/
-- DropForeignKey
ALTER TABLE "Order" DROP CONSTRAINT "Order_pickerId_fkey";

-- AlterTable
ALTER TABLE "Order" DROP COLUMN "pickerEmail",
DROP COLUMN "pickerId",
DROP COLUMN "pickerName",
DROP COLUMN "pickerPhone",
DROP COLUMN "pickupCode",
DROP COLUMN "pickupCodeAttempts",
DROP COLUMN "pickupCodeUsedAt";

-- CreateTable
CREATE TABLE "_OrderToPicker" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_OrderToPicker_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateIndex
CREATE INDEX "_OrderToPicker_B_index" ON "_OrderToPicker"("B");

-- AddForeignKey
ALTER TABLE "_OrderToPicker" ADD CONSTRAINT "_OrderToPicker_A_fkey" FOREIGN KEY ("A") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_OrderToPicker" ADD CONSTRAINT "_OrderToPicker_B_fkey" FOREIGN KEY ("B") REFERENCES "Picker"("id") ON DELETE CASCADE ON UPDATE CASCADE;
