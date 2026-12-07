-- 請求書の下書き・修正中のものを削除できるように（発行の記録は無料枠の数え方に使うので残す）
ALTER TABLE "InvoiceIssue" ADD COLUMN IF NOT EXISTS "issuingCompanyId" TEXT;
ALTER TABLE "InvoiceIssue" ADD COLUMN IF NOT EXISTS "periodLabel" TEXT;
UPDATE "InvoiceIssue" i SET "issuingCompanyId" = v."issuingCompanyId", "periodLabel" = v."periodLabel"
  FROM "Invoice" v WHERE v.id = i."invoiceId" AND i."issuingCompanyId" IS NULL;
ALTER TABLE "InvoiceIssue" ALTER COLUMN "invoiceId" DROP NOT NULL;
ALTER TABLE "InvoiceIssue" DROP CONSTRAINT IF EXISTS "InvoiceIssue_invoiceId_fkey";
ALTER TABLE "InvoiceIssue" ADD CONSTRAINT "InvoiceIssue_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX IF NOT EXISTS "InvoiceIssue_issuingCompanyId_periodLabel_idx" ON "InvoiceIssue"("issuingCompanyId", "periodLabel");
