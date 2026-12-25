-- AlterTable
ALTER TABLE "CompanyMembership" ADD COLUMN "address" TEXT,
ADD COLUMN "phoneNumber" TEXT;

-- これまで会社から見えていた住所・電話番号を、そのまま会社ごとの欄に引き継ぐ
UPDATE "CompanyMembership" m
SET "address" = u."address", "phoneNumber" = u."phoneNumber"
FROM "User" u
WHERE u."id" = m."userId" AND (u."address" IS NOT NULL OR u."phoneNumber" IS NOT NULL);

-- AlterTable
ALTER TABLE "PrivateFile" ADD COLUMN "purpose" TEXT NOT NULL DEFAULT 'DOCUMENT';

-- CreateIndex
CREATE INDEX "PrivateFile_blobUrl_idx" ON "PrivateFile"("blobUrl");
