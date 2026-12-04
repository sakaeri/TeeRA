-- 経費の「よく使う項目」をチームごとに（null は本部）
ALTER TABLE "ExpensePreset" ADD COLUMN IF NOT EXISTS "teamId" TEXT;
