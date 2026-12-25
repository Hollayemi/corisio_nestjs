CREATE TABLE "Picker" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Picker_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Picker_userId_phone_key" ON "Picker"("userId", "phone");
ALTER TABLE "Picker" ADD CONSTRAINT "Picker_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Order"
  ADD COLUMN "pickerId" TEXT,
  ADD COLUMN "pickerName" TEXT,
  ADD COLUMN "pickerPhone" TEXT,
  ADD COLUMN "pickerEmail" TEXT,
  ADD COLUMN "pickupCode" TEXT,
  ADD COLUMN "pickupCodeAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "pickupCodeUsedAt" TIMESTAMP(3);
ALTER TABLE "Order" ADD CONSTRAINT "Order_pickerId_fkey" FOREIGN KEY ("pickerId") REFERENCES "Picker"("id") ON DELETE SET NULL ON UPDATE CASCADE;
