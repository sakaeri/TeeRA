-- 収支で「利益から◯％」を引く項目
CREATE TABLE IF NOT EXISTS "ProfitDeduction" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "rateBp" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProfitDeduction_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ProfitDeduction_companyId_idx" ON "ProfitDeduction"("companyId");

DO $$ BEGIN
  ALTER TABLE "ProfitDeduction" ADD CONSTRAINT "ProfitDeduction_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
