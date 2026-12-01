-- 残業（単価ごと）
ALTER TABLE "CompanyPlacementRate" ADD COLUMN IF NOT EXISTS "overtimeAfterMinutes" INTEGER;
ALTER TABLE "CompanyPlacementRate" ADD COLUMN IF NOT EXISTS "overtimePercent" INTEGER;
ALTER TABLE "CompanyPlacementRate" ADD COLUMN IF NOT EXISTS "overtimeHourly" INTEGER;
ALTER TABLE "StaffTaskRate" ADD COLUMN IF NOT EXISTS "overtimeAfterMinutes" INTEGER;
ALTER TABLE "StaffTaskRate" ADD COLUMN IF NOT EXISTS "overtimePercent" INTEGER;
ALTER TABLE "StaffTaskRate" ADD COLUMN IF NOT EXISTS "overtimeHourly" INTEGER;

ALTER TYPE "SalarySlipLineKind" ADD VALUE IF NOT EXISTS 'OVERTIME';
