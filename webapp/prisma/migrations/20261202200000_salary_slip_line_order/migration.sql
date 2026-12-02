-- 給料明細のPDFの行の並び順（▲▼で並べ替えた目印の配列）
ALTER TABLE "SalarySlip" ADD COLUMN IF NOT EXISTS "lineOrder" JSONB NOT NULL DEFAULT '[]';
