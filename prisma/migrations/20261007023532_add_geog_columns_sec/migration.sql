-- Ensure PostGIS is available
CREATE EXTENSION IF NOT EXISTS postgis;

-- Add geography columns
ALTER TABLE "StoreAddress"
ADD COLUMN "geog" geography(Point, 4326);

ALTER TABLE "StoreLocation"
ADD COLUMN "geog" geography(Point, 4326);

-- Populate geography from existing coordinates
UPDATE "StoreAddress"
SET "geog" = ST_SetSRID(
    ST_MakePoint("longitude", "latitude"),
    4326
)::geography
WHERE "latitude" IS NOT NULL
AND "longitude" IS NOT NULL;

UPDATE "StoreLocation"
SET "geog" = ST_SetSRID(
    ST_MakePoint("longitude", "latitude"),
    4326
)::geography
WHERE "latitude" IS NOT NULL
AND "longitude" IS NOT NULL;

-- Create spatial indexes
CREATE INDEX "StoreAddress_geog_idx"
ON "StoreAddress"
USING GIST ("geog");

CREATE INDEX "StoreLocation_geog_idx"
ON "StoreLocation"
USING GIST ("geog");