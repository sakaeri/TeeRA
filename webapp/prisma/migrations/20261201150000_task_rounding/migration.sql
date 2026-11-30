-- 業務内容ごとの時給の時間の丸め（依頼主の単価・スタッフの単価）
ALTER TABLE "CompanyPlacementRate" ADD COLUMN IF NOT EXISTS "roundingMinutes" INTEGER;
ALTER TABLE "CompanyPlacementRate" ADD COLUMN IF NOT EXISTS "roundingMode" "TimeRoundingMode";
ALTER TABLE "StaffTaskRate" ADD COLUMN IF NOT EXISTS "roundingSource" TEXT NOT NULL DEFAULT 'COMPANY';
ALTER TABLE "StaffTaskRate" ADD COLUMN IF NOT EXISTS "roundingMinutes" INTEGER;
ALTER TABLE "StaffTaskRate" ADD COLUMN IF NOT EXISTS "roundingMode" "TimeRoundingMode";
