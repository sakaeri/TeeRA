-- 間違えて作ったシフトを［削除する］で消した記録
CREATE TABLE IF NOT EXISTS "ShiftDeletionLog" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "shiftDate" DATE NOT NULL,
    "staffUserId" TEXT,
    "staffName" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "hadReport" BOOLEAN NOT NULL DEFAULT false,
    "deletedByUserId" TEXT,
    "deletedByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ShiftDeletionLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ShiftDeletionLog_companyId_shiftDate_idx" ON "ShiftDeletionLog"("companyId", "shiftDate");

DO $$ BEGIN
  ALTER TABLE "ShiftDeletionLog" ADD CONSTRAINT "ShiftDeletionLog_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
