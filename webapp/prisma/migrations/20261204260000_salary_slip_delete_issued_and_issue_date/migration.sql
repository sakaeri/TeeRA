-- 給料明細の発行日を手で直せるように
ALTER TABLE "SalarySlip" ADD COLUMN IF NOT EXISTS "issueDate" TEXT;

-- 発行した明細を削除できるように（発行の記録は無料枠の数え方に使うので残す）
ALTER TABLE "SalarySlipIssue" ADD COLUMN IF NOT EXISTS "companyId" TEXT;
ALTER TABLE "SalarySlipIssue" ADD COLUMN IF NOT EXISTS "targetMonth" TEXT;
UPDATE "SalarySlipIssue" i SET "companyId" = s."companyId", "targetMonth" = s."targetMonth"
  FROM "SalarySlip" s WHERE s.id = i."salarySlipId" AND i."companyId" IS NULL;
ALTER TABLE "SalarySlipIssue" ALTER COLUMN "salarySlipId" DROP NOT NULL;
ALTER TABLE "SalarySlipIssue" DROP CONSTRAINT IF EXISTS "SalarySlipIssue_salarySlipId_fkey";
ALTER TABLE "SalarySlipIssue" ADD CONSTRAINT "SalarySlipIssue_salarySlipId_fkey" FOREIGN KEY ("salarySlipId") REFERENCES "SalarySlip"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX IF NOT EXISTS "SalarySlipIssue_companyId_targetMonth_idx" ON "SalarySlipIssue"("companyId", "targetMonth");
