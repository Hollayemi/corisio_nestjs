ALTER TYPE "LedgerEntryType" ADD VALUE 'DELIVERY_FEE';

ALTER TABLE "User" ADD COLUMN "dispatchOwner" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "PlatformSettings" ADD COLUMN "dispatchCommissionPercent" DECIMAL(5,2) NOT NULL DEFAULT 0;
ALTER TABLE "Order"
  ADD COLUMN "dispatchFee" DECIMAL(12,2),
  ADD COLUMN "dispatchCommission" DECIMAL(12,2);

CREATE TABLE "DispatchLedgerEntry" (
  "id" TEXT NOT NULL,
  "type" "LedgerEntryType" NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "orderId" TEXT,
  "payoutId" TEXT,
  "availableAt" TIMESTAMP(3) NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "createdById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DispatchLedgerEntry_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "DispatchPayout" (
  "id" TEXT NOT NULL,
  "reference" TEXT NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "status" "PayoutStatus" NOT NULL DEFAULT 'REQUESTED',
  "clientRequestId" TEXT NOT NULL,
  "bankCode" TEXT NOT NULL,
  "bankName" TEXT NOT NULL,
  "accountName" TEXT NOT NULL,
  "accountNumberEnc" TEXT NOT NULL,
  "accountLast4" TEXT NOT NULL,
  "requestedById" TEXT NOT NULL,
  "requestedByName" TEXT NOT NULL,
  "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reviewedById" TEXT,
  "reviewedByName" TEXT,
  "reviewedAt" TIMESTAMP(3),
  "paidById" TEXT,
  "processedAt" TIMESTAMP(3),
  "reason" TEXT,
  "transferReference" TEXT,
  CONSTRAINT "DispatchPayout_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "DispatchBankAccount" (
  "id" TEXT NOT NULL DEFAULT 'dispatch',
  "bankCode" TEXT NOT NULL,
  "bankName" TEXT NOT NULL,
  "accountName" TEXT NOT NULL,
  "accountNumberEnc" TEXT NOT NULL,
  "accountLast4" TEXT NOT NULL,
  "verifiedAt" TIMESTAMP(3) NOT NULL,
  "withdrawalsAllowedAfter" TIMESTAMP(3) NOT NULL,
  "updatedById" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DispatchBankAccount_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DispatchLedgerEntry_idempotencyKey_key" ON "DispatchLedgerEntry"("idempotencyKey");
CREATE INDEX "DispatchLedgerEntry_availableAt_idx" ON "DispatchLedgerEntry"("availableAt");
CREATE INDEX "DispatchLedgerEntry_orderId_idx" ON "DispatchLedgerEntry"("orderId");
CREATE UNIQUE INDEX "DispatchPayout_reference_key" ON "DispatchPayout"("reference");
CREATE UNIQUE INDEX "DispatchPayout_clientRequestId_key" ON "DispatchPayout"("clientRequestId");
CREATE INDEX "DispatchPayout_status_requestedAt_idx" ON "DispatchPayout"("status", "requestedAt");

ALTER TABLE "DispatchLedgerEntry" ADD CONSTRAINT "DispatchLedgerEntry_payoutId_fkey"
  FOREIGN KEY ("payoutId") REFERENCES "DispatchPayout"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Delivery orders still open: the fee the customer paid now goes to the dispatch company.
-- Orders already delivered keep their old split (the store was paid the fee).
UPDATE "Order" SET "dispatchFee" = "deliveryFee", "dispatchCommission" = 0
WHERE "deliveryType" = 'DELIVERY' AND "deliveryFee" > 0
  AND "status" IN ('PENDING', 'PROCESSING', 'OUT_FOR_DELIVERY');
