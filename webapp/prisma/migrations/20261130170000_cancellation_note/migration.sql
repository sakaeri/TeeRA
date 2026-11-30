-- キャンセルのメモ
ALTER TABLE "ShiftCancellation" ADD COLUMN IF NOT EXISTS "note" TEXT;
