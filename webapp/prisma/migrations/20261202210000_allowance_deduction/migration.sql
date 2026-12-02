-- 給料から引くもの（従業員食堂の利用など）。手当と同じく勤務に付け、給料明細の控除に入る
ALTER TABLE "Allowance" ADD COLUMN IF NOT EXISTS "isDeduction" BOOLEAN NOT NULL DEFAULT false;
