-- 管理メモ（本部・マネージャーの情報共有）
CREATE TABLE IF NOT EXISTS "ManagerNote" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "title" TEXT,
    "content" TEXT NOT NULL,
    "authorUserId" TEXT,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ManagerNote_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "ManagerNote_companyId_createdAt_idx" ON "ManagerNote"("companyId", "createdAt");
DO $$ BEGIN
  ALTER TABLE "ManagerNote" ADD CONSTRAINT "ManagerNote_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "NoteAttachment" ADD COLUMN IF NOT EXISTS "managerNoteId" TEXT;
CREATE INDEX IF NOT EXISTS "NoteAttachment_managerNoteId_idx" ON "NoteAttachment"("managerNoteId");
DO $$ BEGIN
  ALTER TABLE "NoteAttachment" ADD CONSTRAINT "NoteAttachment_managerNoteId_fkey" FOREIGN KEY ("managerNoteId") REFERENCES "ManagerNote"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 以前の「管理者だけ」のお知らせを管理メモに移す（タイトルはそのまま管理メモのタイトルに。添付も移す）。
-- 移したお知らせは消す（添付は先に付け替えるので一緒には消えない）。何度流しても同じ結果になる
INSERT INTO "ManagerNote" ("id", "companyId", "title", "content", "authorUserId", "pinned", "createdAt")
SELECT 'mn_' || a."id", a."companyId", NULLIF(btrim(a."title"), ''), a."body", a."createdByUserId", a."pinned", a."createdAt"
FROM "CompanyAnnouncement" a
WHERE a."audience" = 'MANAGERS'
ON CONFLICT ("id") DO NOTHING;
UPDATE "NoteAttachment" n
SET "managerNoteId" = 'mn_' || n."companyAnnouncementId", "companyAnnouncementId" = NULL
FROM "CompanyAnnouncement" a
WHERE a."id" = n."companyAnnouncementId" AND a."audience" = 'MANAGERS';
DELETE FROM "CompanyAnnouncement" WHERE "audience" = 'MANAGERS';
