-- 収支の経費の「よく使う項目」
CREATE TABLE IF NOT EXISTS "ExpensePreset" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ExpensePreset_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ExpensePreset_companyId_idx" ON "ExpensePreset"("companyId");

DO $$ BEGIN
  ALTER TABLE "ExpensePreset" ADD CONSTRAINT "ExpensePreset_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
