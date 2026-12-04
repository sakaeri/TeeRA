-- 収支：勤務に結びつかない人件費を入れるチーム（適用開始月つき）
CREATE TABLE IF NOT EXISTS "StaffFinanceTeam" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "staffUserId" TEXT NOT NULL,
    "fromMonth" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "StaffFinanceTeam_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "StaffFinanceTeam_companyId_staffUserId_fromMonth_key" ON "StaffFinanceTeam"("companyId", "staffUserId", "fromMonth");

DO $$ BEGIN
  ALTER TABLE "StaffFinanceTeam" ADD CONSTRAINT "StaffFinanceTeam_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
