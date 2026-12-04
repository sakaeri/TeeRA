-- 業務委託スタッフの請求書の差し戻しのやりとり
CREATE TABLE IF NOT EXISTS "StaffInvoiceMessage" (
  "id" TEXT NOT NULL,
  "staffInvoiceId" TEXT NOT NULL,
  "author" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "userId" TEXT,
  "snapshot" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StaffInvoiceMessage_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "StaffInvoiceMessage_staffInvoiceId_createdAt_idx" ON "StaffInvoiceMessage"("staffInvoiceId", "createdAt");

DO $$ BEGIN
  ALTER TABLE "StaffInvoiceMessage" ADD CONSTRAINT "StaffInvoiceMessage_staffInvoiceId_fkey"
    FOREIGN KEY ("staffInvoiceId") REFERENCES "StaffInvoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 今差し戻し中の請求書は、差し戻した理由・人・日時が残っているので、やりとりの最初の1件にする
-- （以前に差し戻して出し直し済みのものは理由が消えているので作れない）
INSERT INTO "StaffInvoiceMessage" ("id", "staffInvoiceId", "author", "kind", "body", "userId", "snapshot", "createdAt")
SELECT 'sim_rej_' || i."id", i."id", 'COMPANY', 'REJECT', i."returnReason", i."reviewedByUserId",
       jsonb_build_object(
         'total', i."total",
         'workCount', jsonb_array_length(i."workLines"),
         'expenses', i."expenses",
         'note', i."note",
         'issuerName', i."issuerName",
         'issuerAddress', i."issuerAddress",
         'registrationNumber', i."registrationNumber"
       ),
       COALESCE(i."reviewedAt", i."updatedAt")
FROM "StaffInvoice" i
WHERE i."status" = 'RETURNED' AND i."returnReason" IS NOT NULL
ON CONFLICT ("id") DO NOTHING;
