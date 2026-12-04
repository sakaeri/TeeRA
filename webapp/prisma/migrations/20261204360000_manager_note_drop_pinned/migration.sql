-- 管理メモの「固定」はなくした
ALTER TABLE "ManagerNote" DROP COLUMN IF EXISTS "pinned";
