-- UC-S16: cada venda emite a fatura do StockMan (FT <ano>/<nº>, série por UN).
-- Deixa de haver o nº da fatura de um programa externo.
ALTER TABLE "sales" DROP COLUMN "fiscalDocumentNumber";

-- O número da fatura é único na série da UN (o emitente).
DROP INDEX "sales_organizationId_number_key";
CREATE UNIQUE INDEX "sales_businessUnitId_number_key" ON "sales"("businessUnitId", "number");
