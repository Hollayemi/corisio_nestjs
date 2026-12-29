-- Commission can be set per category; each order line records the rate it was charged.
ALTER TABLE "Category" ADD COLUMN "commissionRate" DECIMAL(5,2);
ALTER TABLE "OrderItem" ADD COLUMN "commissionRate" DECIMAL(5,2);
