-- 時給の時間の丸め（会社の給与・依頼主ごとの請求）
DO $$ BEGIN
  CREATE TYPE "TimeRoundingMode" AS ENUM ('DOWN', 'NEAREST', 'UP');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "hourlyRoundingMinutes" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "hourlyRoundingMode" "TimeRoundingMode" NOT NULL DEFAULT 'DOWN';
ALTER TABLE "CompanyRelationship" ADD COLUMN IF NOT EXISTS "billingRoundingMinutes" INTEGER;
ALTER TABLE "CompanyRelationship" ADD COLUMN IF NOT EXISTS "billingRoundingMode" "TimeRoundingMode";
