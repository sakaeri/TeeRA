-- キャンセル補償（キャンセルになった勤務でスタッフに払う額）
DO $$ BEGIN
  CREATE TYPE "CancelStaffPayMode" AS ENUM ('NONE', 'SAME', 'FIXED', 'PERCENT');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "ClientCancelRule" ADD COLUMN IF NOT EXISTS "cancelStaffPayMode" "CancelStaffPayMode" NOT NULL DEFAULT 'NONE';
ALTER TABLE "ClientCancelRule" ADD COLUMN IF NOT EXISTS "cancelStaffPayValue" INTEGER;
ALTER TABLE "CompanyPlacementRate" ADD COLUMN IF NOT EXISTS "cancelStaffPayMode" "CancelStaffPayMode" NOT NULL DEFAULT 'NONE';
ALTER TABLE "CompanyPlacementRate" ADD COLUMN IF NOT EXISTS "cancelStaffPayValue" INTEGER;
ALTER TABLE "ShiftCancellation" ADD COLUMN IF NOT EXISTS "staffPayAmount" INTEGER;

ALTER TYPE "SalarySlipLineKind" ADD VALUE IF NOT EXISTS 'CANCEL_PAY';
