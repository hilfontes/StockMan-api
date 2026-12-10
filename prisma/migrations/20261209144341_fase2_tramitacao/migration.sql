-- CreateEnum
CREATE TYPE "TransportMode" AS ENUM ('OWN_VEHICLE', 'CARRIER', 'HAND_DELIVERY');

-- CreateEnum
CREATE TYPE "DiscrepancyType" AS ENUM ('SHORTAGE', 'SURPLUS', 'DAMAGE');

-- CreateEnum
CREATE TYPE "DiscrepancyStatus" AS ENUM ('OPEN', 'DISPUTED', 'RESOLVED');

-- CreateEnum
CREATE TYPE "DiscrepancyResolution" AS ENUM ('FOUND_AT_ORIGIN', 'COMPLEMENTARY_SHIPMENT', 'TRANSIT_LOSS', 'ORIGIN_ERROR_CONFIRMED', 'RETURN_TO_ORIGIN', 'ACCEPT_AS_ENTRY', 'WRITE_OFF', 'ACCEPT_DAMAGED');

-- CreateEnum
CREATE TYPE "SupplierReceiptStatus" AS ENUM ('EXPECTED', 'IN_PROGRESS', 'PENDING_APPROVAL', 'CONFIRMED', 'CANCELLED', 'VOIDED');

-- CreateEnum
CREATE TYPE "SupplierDocumentType" AS ENUM ('DELIVERY_NOTE', 'INVOICE', 'INVOICE_RECEIPT');

-- AlterTable
ALTER TABLE "business_units" ADD COLUMN     "allowSelfApproval" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "blindReceiving" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "costVarianceAlertPct" INTEGER NOT NULL DEFAULT 10,
ADD COLUMN     "minShelfLifeDays" INTEGER NOT NULL DEFAULT 30,
ADD COLUMN     "transitAlertDays" INTEGER NOT NULL DEFAULT 3;

-- AlterTable
ALTER TABLE "stock_movements" ADD COLUMN     "notes" TEXT;

-- AlterTable
ALTER TABLE "transfer_lines" ADD COLUMN     "approvalNote" TEXT,
ADD COLUMN     "lineNo" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "receiveNote" TEXT,
ADD COLUMN     "shipNote" TEXT,
ADD COLUMN     "unexpected" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "transfers" ADD COLUMN     "cancelledAt" TIMESTAMP(3),
ADD COLUMN     "cancelledById" UUID,
ADD COLUMN     "carrierName" TEXT,
ADD COLUMN     "driverName" TEXT,
ADD COLUMN     "guidePrintCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "parentTransferId" UUID,
ADD COLUMN     "receivedVolumes" INTEGER,
ADD COLUMN     "receivingDraft" JSONB,
ADD COLUMN     "rejectedAt" TIMESTAMP(3),
ADD COLUMN     "rejectedById" UUID,
ADD COLUMN     "requiresDestinationApproval" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "transportMode" "TransportMode",
ADD COLUMN     "vehiclePlate" TEXT,
ADD COLUMN     "volumes" INTEGER;

-- CreateTable
CREATE TABLE "transfer_line_lots" (
    "id" UUID NOT NULL,
    "lineId" UUID NOT NULL,
    "lotNumber" TEXT NOT NULL,
    "expiryDate" DATE NOT NULL,
    "shippedQty" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "receivedQty" DECIMAL(18,3),
    "damagedQty" DECIMAL(18,3),

    CONSTRAINT "transfer_line_lots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transfer_discrepancies" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "transferId" UUID NOT NULL,
    "lineId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "lotNumber" TEXT,
    "expiryDate" DATE,
    "type" "DiscrepancyType" NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL,
    "status" "DiscrepancyStatus" NOT NULL DEFAULT 'OPEN',
    "resolution" "DiscrepancyResolution",
    "responsible" TEXT,
    "comment" TEXT,
    "disputeReason" TEXT,
    "disputedById" UUID,
    "disputedAt" TIMESTAMP(3),
    "resolvedById" UUID,
    "resolvedAt" TIMESTAMP(3),
    "followUpTransferId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transfer_discrepancies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_receipts" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "businessUnitId" UUID NOT NULL,
    "stockPointId" UUID NOT NULL,
    "supplierId" UUID NOT NULL,
    "number" TEXT,
    "status" "SupplierReceiptStatus" NOT NULL,
    "documentType" "SupplierDocumentType",
    "documentNumber" TEXT,
    "documentDate" DATE,
    "expectedDate" DATE,
    "receivedDate" DATE,
    "orderNumber" TEXT,
    "updateCostPrice" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "parentReceiptId" UUID,
    "createdById" UUID NOT NULL,
    "approvalRequestedAt" TIMESTAMP(3),
    "confirmedById" UUID,
    "confirmedAt" TIMESTAMP(3),
    "cancelledById" UUID,
    "cancelledAt" TIMESTAMP(3),
    "cancellationReason" TEXT,
    "voidedById" UUID,
    "voidedAt" TIMESTAMP(3),
    "voidReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "supplier_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_receipt_lines" (
    "id" UUID NOT NULL,
    "receiptId" UUID NOT NULL,
    "lineNo" INTEGER NOT NULL DEFAULT 0,
    "productId" UUID NOT NULL,
    "expectedQty" DECIMAL(18,3),
    "quantity" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "rejectedQty" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "unitCost" DECIMAL(18,4) NOT NULL,
    "lotNumber" TEXT,
    "expiryDate" DATE,
    "notes" TEXT,

    CONSTRAINT "supplier_receipt_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document_events" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "documentType" TEXT NOT NULL,
    "documentId" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "userId" UUID,
    "comment" TEXT,
    "data" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "transfer_line_lots_lineId_lotNumber_key" ON "transfer_line_lots"("lineId", "lotNumber");

-- CreateIndex
CREATE INDEX "transfer_discrepancies_organizationId_status_idx" ON "transfer_discrepancies"("organizationId", "status");

-- CreateIndex
CREATE INDEX "transfer_discrepancies_transferId_idx" ON "transfer_discrepancies"("transferId");

-- CreateIndex
CREATE INDEX "supplier_receipts_organizationId_status_idx" ON "supplier_receipts"("organizationId", "status");

-- CreateIndex
CREATE INDEX "supplier_receipts_organizationId_supplierId_documentNumber_idx" ON "supplier_receipts"("organizationId", "supplierId", "documentNumber");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_receipts_organizationId_number_key" ON "supplier_receipts"("organizationId", "number");

-- CreateIndex
CREATE INDEX "supplier_receipt_lines_receiptId_idx" ON "supplier_receipt_lines"("receiptId");

-- CreateIndex
CREATE INDEX "supplier_receipt_lines_productId_idx" ON "supplier_receipt_lines"("productId");

-- CreateIndex
CREATE INDEX "document_events_documentType_documentId_createdAt_idx" ON "document_events"("documentType", "documentId", "createdAt");

-- CreateIndex
CREATE INDEX "stock_movements_documentId_idx" ON "stock_movements"("documentId");

-- CreateIndex
CREATE INDEX "transfer_lines_transferId_idx" ON "transfer_lines"("transferId");

-- AddForeignKey
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_originStockPointId_fkey" FOREIGN KEY ("originStockPointId") REFERENCES "stock_points"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_destinationStockPointId_fkey" FOREIGN KEY ("destinationStockPointId") REFERENCES "stock_points"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_parentTransferId_fkey" FOREIGN KEY ("parentTransferId") REFERENCES "transfers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfer_lines" ADD CONSTRAINT "transfer_lines_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfer_line_lots" ADD CONSTRAINT "transfer_line_lots_lineId_fkey" FOREIGN KEY ("lineId") REFERENCES "transfer_lines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfer_discrepancies" ADD CONSTRAINT "transfer_discrepancies_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "transfers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfer_discrepancies" ADD CONSTRAINT "transfer_discrepancies_lineId_fkey" FOREIGN KEY ("lineId") REFERENCES "transfer_lines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_receipts" ADD CONSTRAINT "supplier_receipts_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_receipts" ADD CONSTRAINT "supplier_receipts_stockPointId_fkey" FOREIGN KEY ("stockPointId") REFERENCES "stock_points"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_receipt_lines" ADD CONSTRAINT "supplier_receipt_lines_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "supplier_receipts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_receipt_lines" ADD CONSTRAINT "supplier_receipt_lines_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
