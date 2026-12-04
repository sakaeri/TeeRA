-- 収支の「その他の経費」
CREATE TABLE IF NOT EXISTS "TeamExpense" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "teamId" TEXT,
    "date" DATE NOT NULL,
    "name" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "memo" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "TeamExpense_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "TeamExpense_companyId_date_idx" ON "TeamExpense"("companyId", "date");
DO $$ BEGIN
  ALTER TABLE "TeamExpense" ADD CONSTRAINT "TeamExpense_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "TeamExpense" ADD CONSTRAINT "TeamExpense_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 経費の写真（社内メモの添付と同じ仕組み）
ALTER TABLE "NoteAttachment" ADD COLUMN IF NOT EXISTS "teamExpenseId" TEXT;
CREATE INDEX IF NOT EXISTS "NoteAttachment_teamExpenseId_idx" ON "NoteAttachment"("teamExpenseId");
DO $$ BEGIN
  ALTER TABLE "NoteAttachment" ADD CONSTRAINT "NoteAttachment_teamExpenseId_fkey" FOREIGN KEY ("teamExpenseId") REFERENCES "TeamExpense"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
