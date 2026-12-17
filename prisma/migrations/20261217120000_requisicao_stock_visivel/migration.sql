-- AlterTable
ALTER TABLE "business_units" ADD COLUMN     "requisitionStockVisible" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "requisitionStockVisibleToOperators" BOOLEAN NOT NULL DEFAULT false;
