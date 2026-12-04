-- 収支の「年間」の年度初めの月（1＝1月〜12月）
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "financeFiscalStartMonth" INTEGER NOT NULL DEFAULT 1;
