-- 社内メモのタイトル（任意）。同じタイトルのメモを1つの塊にまとめて見せる
ALTER TABLE "StaffNote" ADD COLUMN IF NOT EXISTS "title" TEXT;
ALTER TABLE "RelationshipNote" ADD COLUMN IF NOT EXISTS "title" TEXT;
