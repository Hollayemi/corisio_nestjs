CREATE TABLE "DispatchCompany" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DispatchCompany_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DispatchCompany_name_key" ON "DispatchCompany"("name");

-- Everything that exists today belongs to the first company.
INSERT INTO "DispatchCompany" ("id", "name") VALUES ('big-energy', 'Big Energy Logistics');

ALTER TABLE "User" ADD COLUMN "dispatchCompanyId" TEXT;
UPDATE "User" SET "dispatchCompanyId" = 'big-energy' WHERE "role" = 'DISPATCHER';

ALTER TABLE "Rider" ADD COLUMN "companyId" TEXT;
UPDATE "Rider" SET "companyId" = 'big-energy';
ALTER TABLE "Rider" ALTER COLUMN "companyId" SET NOT NULL;

ALTER TABLE "Order" ADD COLUMN "dispatchCompanyId" TEXT;
-- Orders already with a rider, or delivered by dispatch, stay with that company.
UPDATE "Order" SET "dispatchCompanyId" = 'big-energy' WHERE "deliveryType" = 'DELIVERY' AND (
  "riderId" IS NOT NULL
  OR "status" = 'OUT_FOR_DELIVERY'
  OR "id" IN (SELECT "orderId" FROM "DispatchLedgerEntry" WHERE "orderId" IS NOT NULL)
);

ALTER TABLE "DispatchLedgerEntry" ADD COLUMN "companyId" TEXT;
UPDATE "DispatchLedgerEntry" SET "companyId" = 'big-energy';
ALTER TABLE "DispatchLedgerEntry" ALTER COLUMN "companyId" SET NOT NULL;

ALTER TABLE "DispatchPayout" ADD COLUMN "companyId" TEXT;
UPDATE "DispatchPayout" SET "companyId" = 'big-energy';
ALTER TABLE "DispatchPayout" ALTER COLUMN "companyId" SET NOT NULL;

-- One bank account per company, keyed by the company's id.
ALTER TABLE "DispatchBankAccount" ALTER COLUMN "id" DROP DEFAULT;
UPDATE "DispatchBankAccount" SET "id" = 'big-energy';

CREATE INDEX "Order_dispatchCompanyId_status_idx" ON "Order"("dispatchCompanyId", "status");
CREATE INDEX "Rider_companyId_idx" ON "Rider"("companyId");
CREATE INDEX "DispatchLedgerEntry_companyId_availableAt_idx" ON "DispatchLedgerEntry"("companyId", "availableAt");
CREATE INDEX "DispatchPayout_companyId_requestedAt_idx" ON "DispatchPayout"("companyId", "requestedAt");

ALTER TABLE "User" ADD CONSTRAINT "User_dispatchCompanyId_fkey" FOREIGN KEY ("dispatchCompanyId") REFERENCES "DispatchCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Rider" ADD CONSTRAINT "Rider_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "DispatchCompany"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Order" ADD CONSTRAINT "Order_dispatchCompanyId_fkey" FOREIGN KEY ("dispatchCompanyId") REFERENCES "DispatchCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "DispatchLedgerEntry" ADD CONSTRAINT "DispatchLedgerEntry_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "DispatchCompany"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DispatchPayout" ADD CONSTRAINT "DispatchPayout_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "DispatchCompany"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
