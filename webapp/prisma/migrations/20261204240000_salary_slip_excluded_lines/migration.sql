-- 給料明細：✕で外した自動の項目と、自動で入れた月給の行の印
ALTER TABLE "SalarySlip" ADD COLUMN IF NOT EXISTS "excludedLineKeys" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "SalarySlipLine" ADD COLUMN IF NOT EXISTS "autoKey" TEXT;
