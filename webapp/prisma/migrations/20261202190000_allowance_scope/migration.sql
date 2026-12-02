-- 手当を使う勤務先・対象のスタッフ（空＝すべて。今ある手当は今まで通りすべてに出る）
ALTER TABLE "Allowance" ADD COLUMN IF NOT EXISTS "workplaceKeys" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "Allowance" ADD COLUMN IF NOT EXISTS "staffUserIds" JSONB NOT NULL DEFAULT '[]';
