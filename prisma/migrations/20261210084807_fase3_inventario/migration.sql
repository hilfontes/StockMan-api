-- CreateEnum
CREATE TYPE "InventoryStatus" AS ENUM ('DRAFT', 'COUNTING', 'REVIEW', 'PENDING_APPROVAL', 'REGULARIZED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "InventoryType" AS ENUM ('TOTAL', 'CATEGORY', 'LIST', 'CYCLIC');

-- CreateEnum
CREATE TYPE "UncountedPolicy" AS ENUM ('KEEP_SYSTEM', 'ZERO');

-- CreateEnum
CREATE TYPE "AdjustmentStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "AdjustmentReason" AS ENUM ('BREAKAGE', 'THEFT', 'EXPIRED', 'INTERNAL_CONSUMPTION', 'GIFT_SAMPLE', 'ERROR_CORRECTION', 'OTHER');

-- CreateEnum
CREATE TYPE "AlertStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'CLOSED');

-- CreateEnum
CREATE TYPE "RequisitionStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'IN_ANALYSIS', 'FULFILLED', 'PARTIALLY_FULFILLED', 'REFUSED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "SupplierReturnStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SHIPPED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "SupplierReturnReason" AS ENUM ('DEFECT', 'EXPIRY', 'EXCESS', 'SUPPLY_ERROR', 'OTHER');

-- CreateEnum
CREATE TYPE "SupplierReturnResolution" AS ENUM ('CREDIT_NOTE', 'REPLACEMENT', 'NO_COMPENSATION');

-- CreateEnum
CREATE TYPE "TransferReturnReason" AS ENUM ('DAMAGED', 'WRONG_SHIPMENT', 'REFUSED', 'OTHER');

-- AlterTable
ALTER TABLE "business_units" ADD COLUMN     "adjustmentAutoApproveLimit" DECIMAL(18,2) NOT NULL DEFAULT 0,
ADD COLUMN     "inventoryApprovalLimit" DECIMAL(18,2) NOT NULL DEFAULT 100000,
ADD COLUMN     "inventoryTolerancePct" INTEGER NOT NULL DEFAULT 5,
ADD COLUMN     "returnApprovalLimit" DECIMAL(18,2) NOT NULL DEFAULT 100000,
ADD COLUMN     "returnAutoApproveTransfers" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "stock_balances" ADD COLUMN     "lastCountedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "stock_lots" ADD COLUMN     "onPromotion" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "transfers" ADD COLUMN     "requisitionId" UUID,
ADD COLUMN     "returnReason" "TransferReturnReason";

-- CreateTable
CREATE TABLE "inventories" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "businessUnitId" UUID NOT NULL,
    "stockPointId" UUID NOT NULL,
    "number" TEXT,
    "type" "InventoryType" NOT NULL,
    "status" "InventoryStatus" NOT NULL DEFAULT 'DRAFT',
    "description" TEXT,
    "plannedDate" DATE,
    "blindCount" BOOLEAN NOT NULL DEFAULT true,
    "blockMovements" BOOLEAN NOT NULL DEFAULT false,
    "categoryIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "cyclicCount" INTEGER,
    "uncountedPolicy" "UncountedPolicy",
    "createdById" UUID NOT NULL,
    "startedById" UUID,
    "startedAt" TIMESTAMP(3),
    "countClosedById" UUID,
    "countClosedAt" TIMESTAMP(3),
    "approvalRequestedById" UUID,
    "approvalRequestedAt" TIMESTAMP(3),
    "approvalComment" TEXT,
    "approvedById" UUID,
    "approvedAt" TIMESTAMP(3),
    "regularizedById" UUID,
    "regularizedAt" TIMESTAMP(3),
    "cancelledById" UUID,
    "cancelledAt" TIMESTAMP(3),
    "cancellationReason" TEXT,
    "differenceValue" DECIMAL(18,2),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "inventories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_counters" (
    "inventoryId" UUID NOT NULL,
    "userId" UUID NOT NULL,

    CONSTRAINT "inventory_counters_pkey" PRIMARY KEY ("inventoryId","userId")
);

-- CreateTable
CREATE TABLE "inventory_lines" (
    "id" UUID NOT NULL,
    "inventoryId" UUID NOT NULL,
    "lineNo" INTEGER NOT NULL DEFAULT 0,
    "productId" UUID NOT NULL,
    "lotNumber" TEXT,
    "expiryDate" DATE,
    "systemQty" DECIMAL(18,3),
    "countedQty" DECIMAL(18,3),
    "countedById" UUID,
    "countedAt" TIMESTAMP(3),
    "recount" BOOLEAN NOT NULL DEFAULT false,
    "recountNo" INTEGER NOT NULL DEFAULT 0,
    "unexpected" BOOLEAN NOT NULL DEFAULT false,
    "unitCost" DECIMAL(18,4),
    "reason" TEXT,
    "adjustedQty" DECIMAL(18,3),

    CONSTRAINT "inventory_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "adjustments" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "businessUnitId" UUID NOT NULL,
    "stockPointId" UUID NOT NULL,
    "number" TEXT,
    "status" "AdjustmentStatus" NOT NULL DEFAULT 'DRAFT',
    "direction" "MovementDirection" NOT NULL,
    "reason" "AdjustmentReason" NOT NULL,
    "reasonDescription" TEXT,
    "notes" TEXT,
    "totalValue" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "autoApproved" BOOLEAN NOT NULL DEFAULT false,
    "createdById" UUID NOT NULL,
    "submittedAt" TIMESTAMP(3),
    "approvedById" UUID,
    "approvedAt" TIMESTAMP(3),
    "rejectedById" UUID,
    "rejectedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "cancelledById" UUID,
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "adjustment_lines" (
    "id" UUID NOT NULL,
    "adjustmentId" UUID NOT NULL,
    "lineNo" INTEGER NOT NULL DEFAULT 0,
    "productId" UUID NOT NULL,
    "lotNumber" TEXT,
    "expiryDate" DATE,
    "quantity" DECIMAL(18,3) NOT NULL,
    "unitCost" DECIMAL(18,4) NOT NULL,
    "notes" TEXT,

    CONSTRAINT "adjustment_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "replenishment_alerts" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "stockPointId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "status" "AlertStatus" NOT NULL DEFAULT 'OPEN',
    "level" TEXT NOT NULL,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),
    "documentType" TEXT,
    "documentId" UUID,
    "documentNumber" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "replenishment_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "requisitions" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "number" TEXT,
    "status" "RequisitionStatus" NOT NULL DEFAULT 'DRAFT',
    "priority" "TransferPriority" NOT NULL DEFAULT 'NORMAL',
    "requestingStockPointId" UUID NOT NULL,
    "supplyingStockPointId" UUID NOT NULL,
    "requestingBusinessUnitId" UUID NOT NULL,
    "supplyingBusinessUnitId" UUID NOT NULL,
    "neededBy" DATE,
    "justification" TEXT,
    "createdById" UUID NOT NULL,
    "submittedAt" TIMESTAMP(3),
    "analysisById" UUID,
    "analysisAt" TIMESTAMP(3),
    "refusedById" UUID,
    "refusedAt" TIMESTAMP(3),
    "refusalReason" TEXT,
    "cancelledById" UUID,
    "cancelledAt" TIMESTAMP(3),
    "cancellationReason" TEXT,
    "balanceOpen" BOOLEAN NOT NULL DEFAULT false,
    "closedAt" TIMESTAMP(3),
    "parentRequisitionId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "requisitions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "requisition_lines" (
    "id" UUID NOT NULL,
    "requisitionId" UUID NOT NULL,
    "lineNo" INTEGER NOT NULL DEFAULT 0,
    "productId" UUID NOT NULL,
    "requestedQty" DECIMAL(18,3) NOT NULL,
    "fulfilledQty" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "closedQty" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "notes" TEXT,

    CONSTRAINT "requisition_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_returns" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "businessUnitId" UUID NOT NULL,
    "stockPointId" UUID NOT NULL,
    "supplierId" UUID NOT NULL,
    "receiptId" UUID,
    "number" TEXT,
    "status" "SupplierReturnStatus" NOT NULL DEFAULT 'DRAFT',
    "reason" "SupplierReturnReason" NOT NULL,
    "notes" TEXT,
    "totalValue" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "createdById" UUID NOT NULL,
    "submittedAt" TIMESTAMP(3),
    "approvedById" UUID,
    "approvedAt" TIMESTAMP(3),
    "rejectedById" UUID,
    "rejectedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "shippedById" UUID,
    "shippedAt" TIMESTAMP(3),
    "cancelledById" UUID,
    "cancelledAt" TIMESTAMP(3),
    "cancellationReason" TEXT,
    "resolution" "SupplierReturnResolution",
    "resolutionNote" TEXT,
    "resolvedById" UUID,
    "resolvedAt" TIMESTAMP(3),
    "printCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "supplier_returns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_return_lines" (
    "id" UUID NOT NULL,
    "returnId" UUID NOT NULL,
    "lineNo" INTEGER NOT NULL DEFAULT 0,
    "productId" UUID NOT NULL,
    "receiptLineId" UUID,
    "lotNumber" TEXT,
    "expiryDate" DATE,
    "quantity" DECIMAL(18,3) NOT NULL,
    "unitCost" DECIMAL(18,4) NOT NULL,
    "notes" TEXT,

    CONSTRAINT "supplier_return_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "inventories_organizationId_status_idx" ON "inventories"("organizationId", "status");

-- CreateIndex
CREATE INDEX "inventories_organizationId_stockPointId_idx" ON "inventories"("organizationId", "stockPointId");

-- CreateIndex
CREATE UNIQUE INDEX "inventories_organizationId_number_key" ON "inventories"("organizationId", "number");

-- CreateIndex
CREATE INDEX "inventory_lines_inventoryId_idx" ON "inventory_lines"("inventoryId");

-- CreateIndex
CREATE INDEX "inventory_lines_productId_idx" ON "inventory_lines"("productId");

-- CreateIndex
CREATE INDEX "adjustments_organizationId_status_idx" ON "adjustments"("organizationId", "status");

-- CreateIndex
CREATE INDEX "adjustments_organizationId_stockPointId_idx" ON "adjustments"("organizationId", "stockPointId");

-- CreateIndex
CREATE UNIQUE INDEX "adjustments_organizationId_number_key" ON "adjustments"("organizationId", "number");

-- CreateIndex
CREATE INDEX "adjustment_lines_adjustmentId_idx" ON "adjustment_lines"("adjustmentId");

-- CreateIndex
CREATE INDEX "adjustment_lines_productId_idx" ON "adjustment_lines"("productId");

-- CreateIndex
CREATE INDEX "replenishment_alerts_organizationId_status_idx" ON "replenishment_alerts"("organizationId", "status");

-- CreateIndex
CREATE INDEX "replenishment_alerts_stockPointId_productId_idx" ON "replenishment_alerts"("stockPointId", "productId");

-- CreateIndex
CREATE INDEX "requisitions_organizationId_status_idx" ON "requisitions"("organizationId", "status");

-- CreateIndex
CREATE INDEX "requisitions_organizationId_requestingStockPointId_idx" ON "requisitions"("organizationId", "requestingStockPointId");

-- CreateIndex
CREATE INDEX "requisitions_organizationId_supplyingStockPointId_idx" ON "requisitions"("organizationId", "supplyingStockPointId");

-- CreateIndex
CREATE UNIQUE INDEX "requisitions_organizationId_number_key" ON "requisitions"("organizationId", "number");

-- CreateIndex
CREATE INDEX "requisition_lines_requisitionId_idx" ON "requisition_lines"("requisitionId");

-- CreateIndex
CREATE INDEX "requisition_lines_productId_idx" ON "requisition_lines"("productId");

-- CreateIndex
CREATE INDEX "supplier_returns_organizationId_status_idx" ON "supplier_returns"("organizationId", "status");

-- CreateIndex
CREATE INDEX "supplier_returns_receiptId_idx" ON "supplier_returns"("receiptId");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_returns_organizationId_number_key" ON "supplier_returns"("organizationId", "number");

-- CreateIndex
CREATE INDEX "supplier_return_lines_returnId_idx" ON "supplier_return_lines"("returnId");

-- CreateIndex
CREATE INDEX "supplier_return_lines_productId_idx" ON "supplier_return_lines"("productId");

-- CreateIndex
CREATE INDEX "transfers_requisitionId_idx" ON "transfers"("requisitionId");

-- AddForeignKey
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_requisitionId_fkey" FOREIGN KEY ("requisitionId") REFERENCES "requisitions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventories" ADD CONSTRAINT "inventories_stockPointId_fkey" FOREIGN KEY ("stockPointId") REFERENCES "stock_points"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_counters" ADD CONSTRAINT "inventory_counters_inventoryId_fkey" FOREIGN KEY ("inventoryId") REFERENCES "inventories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_lines" ADD CONSTRAINT "inventory_lines_inventoryId_fkey" FOREIGN KEY ("inventoryId") REFERENCES "inventories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_lines" ADD CONSTRAINT "inventory_lines_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "adjustments" ADD CONSTRAINT "adjustments_stockPointId_fkey" FOREIGN KEY ("stockPointId") REFERENCES "stock_points"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "adjustment_lines" ADD CONSTRAINT "adjustment_lines_adjustmentId_fkey" FOREIGN KEY ("adjustmentId") REFERENCES "adjustments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "adjustment_lines" ADD CONSTRAINT "adjustment_lines_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "requisitions" ADD CONSTRAINT "requisitions_requestingStockPointId_fkey" FOREIGN KEY ("requestingStockPointId") REFERENCES "stock_points"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "requisitions" ADD CONSTRAINT "requisitions_supplyingStockPointId_fkey" FOREIGN KEY ("supplyingStockPointId") REFERENCES "stock_points"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "requisition_lines" ADD CONSTRAINT "requisition_lines_requisitionId_fkey" FOREIGN KEY ("requisitionId") REFERENCES "requisitions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "requisition_lines" ADD CONSTRAINT "requisition_lines_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_stockPointId_fkey" FOREIGN KEY ("stockPointId") REFERENCES "stock_points"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "supplier_receipts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_return_lines" ADD CONSTRAINT "supplier_return_lines_returnId_fkey" FOREIGN KEY ("returnId") REFERENCES "supplier_returns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_return_lines" ADD CONSTRAINT "supplier_return_lines_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- UC-S11 — no máximo um alerta de reposição não fechado por produto e ponto de stock
CREATE UNIQUE INDEX "replenishment_alerts_open_unique"
  ON "replenishment_alerts" ("stockPointId", "productId")
  WHERE status <> 'CLOSED';
