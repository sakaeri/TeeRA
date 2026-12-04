-- 業務報告の差し戻しのやりとり
CREATE TABLE IF NOT EXISTS "WorkReportMessage" (
    "id" TEXT NOT NULL,
    "workReportId" TEXT NOT NULL,
    "author" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WorkReportMessage_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "WorkReportMessage_workReportId_createdAt_idx" ON "WorkReportMessage"("workReportId", "createdAt");
DO $$ BEGIN
  ALTER TABLE "WorkReportMessage" ADD CONSTRAINT "WorkReportMessage_workReportId_fkey" FOREIGN KEY ("workReportId") REFERENCES "WorkReport"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- これまでの最後の差し戻し理由・会社の修正を、やりとりの最初の1件として入れておく（1回だけ）
INSERT INTO "WorkReportMessage" ("id", "workReportId", "author", "kind", "body", "userId", "createdAt")
SELECT 'wrm_rej_' || r."id", r."id", 'COMPANY', 'REJECT', r."rejectionReason", r."approverUserId", COALESCE(r."approvedAt", r."updatedAt")
FROM "WorkReport" r
WHERE r."rejectionReason" IS NOT NULL
  AND r."rejectionReason" <> '会社の修正内容に同意できないとして差し戻されています。正しい時間に直して再提出してください。'
ON CONFLICT ("id") DO NOTHING;
INSERT INTO "WorkReportMessage" ("id", "workReportId", "author", "kind", "body", "userId", "createdAt")
SELECT 'wrm_cor_' || r."id", r."id", 'COMPANY', 'CORRECT', COALESCE(r."correctionSummary", '内容') || 'を直しました', r."correctedByUserId", r."correctedAt"
FROM "WorkReport" r
WHERE r."correctedAt" IS NOT NULL
ON CONFLICT ("id") DO NOTHING;
