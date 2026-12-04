-- お知らせを「固定して残す（資料）」
ALTER TABLE "CompanyAnnouncement" ADD COLUMN IF NOT EXISTS "pinned" BOOLEAN NOT NULL DEFAULT false;
