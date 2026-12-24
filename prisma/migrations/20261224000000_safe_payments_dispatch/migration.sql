-- The previous migration dropped the "geog" columns but left the triggers that write to them,
-- so saving any store location failed. Put them back.
ALTER TABLE "StoreLocation" ADD COLUMN IF NOT EXISTS "geog" geography(Point, 4326);
ALTER TABLE "StoreAddress" ADD COLUMN IF NOT EXISTS "geog" geography(Point, 4326);
UPDATE "StoreLocation" SET "geog" = ST_SetSRID(ST_MakePoint("longitude", "latitude"), 4326)::geography WHERE "geog" IS NULL;
UPDATE "StoreAddress" SET "geog" = ST_SetSRID(ST_MakePoint("longitude", "latitude"), 4326)::geography WHERE "geog" IS NULL;
CREATE INDEX IF NOT EXISTS "StoreLocation_geog_idx" ON "StoreLocation" USING GIST ("geog");
CREATE INDEX IF NOT EXISTS "StoreAddress_geog_idx" ON "StoreAddress" USING GIST ("geog");

-- New logistics roles
ALTER TYPE "Role" ADD VALUE 'DISPATCHER';
ALTER TYPE "Role" ADD VALUE 'RIDER';

CREATE TYPE "RefundStatus" AS ENUM ('REQUESTED', 'PROCESSING', 'PROCESSED', 'FAILED', 'REJECTED');

ALTER TABLE "Order"
  ADD COLUMN "paidAt" TIMESTAMP(3),
  ADD COLUMN "expiresAt" TIMESTAMP(3),
  ADD COLUMN "promoUsage" JSONB,
  ADD COLUMN "deliveryCode" TEXT,
  ADD COLUMN "deliveryCodeAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "riderId" TEXT,
  ADD COLUMN "assignedAt" TIMESTAMP(3),
  ADD COLUMN "pickedUpAt" TIMESTAMP(3),
  ADD COLUMN "deliveryFailureReason" TEXT;

CREATE TABLE "Rider" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "vehicle" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Rider_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Refund" (
  "id" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "paymentId" TEXT NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "status" "RefundStatus" NOT NULL DEFAULT 'REQUESTED',
  "reason" TEXT NOT NULL,
  "failureReason" TEXT,
  "note" TEXT,
  "providerRef" TEXT,
  "reviewedById" TEXT,
  "reviewedAt" TIMESTAMP(3),
  "processedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Refund_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Rider_userId_key" ON "Rider"("userId");
CREATE UNIQUE INDEX "Refund_paymentId_key" ON "Refund"("paymentId");
CREATE INDEX "Refund_orderId_idx" ON "Refund"("orderId");
CREATE INDEX "Refund_status_idx" ON "Refund"("status");
CREATE INDEX "Order_status_expiresAt_idx" ON "Order"("status", "expiresAt");
CREATE INDEX "Order_riderId_status_idx" ON "Order"("riderId", "status");

ALTER TABLE "Rider" ADD CONSTRAINT "Rider_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Order" ADD CONSTRAINT "Order_riderId_fkey" FOREIGN KEY ("riderId") REFERENCES "Rider"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ── Existing data ──

-- 1. Orders with a successful payment are paid.
UPDATE "Order" o SET "paidAt" = COALESCE(p."paidAt", p."updatedAt")
FROM "Payment" p WHERE p."orderId" = o."id" AND p."status" = 'SUCCESS';

-- 2. Repair delivered orders that reopening the verify link had reset to PENDING.
UPDATE "Order" SET "status" = 'DELIVERED' WHERE "status" = 'PENDING' AND "deliveredAt" IS NOT NULL;

-- The verify link could also reopen a cancelled order, whose stock was already returned.
UPDATE "Order" SET "status" = 'CANCELLED' WHERE "status" = 'PENDING' AND "cancelledAt" IS NOT NULL;

-- 3. Unpaid open orders get a 30 minute window, then release their stock.
UPDATE "Order" SET "expiresAt" = (now() AT TIME ZONE 'utc') + interval '30 minutes'
WHERE "status" = 'PENDING' AND "paidAt" IS NULL;

-- 4. Paid delivery orders still open need a delivery code.
UPDATE "Order" SET "deliveryCode" = lpad(floor(random() * 1000000)::int::text, 6, '0')
WHERE "deliveryType" = 'DELIVERY' AND "paidAt" IS NOT NULL
  AND "status" IN ('PENDING', 'PROCESSING', 'OUT_FOR_DELIVERY');

-- 5. Cancelled orders that had been paid are queued for finance to review.
INSERT INTO "Refund" ("id", "orderId", "paymentId", "amount", "reason", "updatedAt")
SELECT 'rf_' || md5(p."id"), o."id", p."id", p."amount",
  'Paid order was cancelled before refunds were tracked. Check it was not refunded by hand.', now() AT TIME ZONE 'utc'
FROM "Order" o JOIN "Payment" p ON p."orderId" = o."id"
WHERE o."status" = 'CANCELLED' AND p."status" = 'SUCCESS';
