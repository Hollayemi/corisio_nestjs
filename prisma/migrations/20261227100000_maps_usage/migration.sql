CREATE TABLE "MapsUsage" (
    "key" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "MapsUsage_pkey" PRIMARY KEY ("key","day")
);
