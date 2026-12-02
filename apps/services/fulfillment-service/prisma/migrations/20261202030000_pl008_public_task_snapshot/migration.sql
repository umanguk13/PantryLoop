ALTER TABLE "fulfillment"
  ADD COLUMN "food_summary" TEXT,
  ADD COLUMN "pickup_locality" TEXT,
  ADD COLUMN "collection_deadline" TIMESTAMPTZ(3);
