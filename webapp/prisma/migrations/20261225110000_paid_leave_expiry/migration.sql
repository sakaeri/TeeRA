-- 有給の持ち越しの期限（付与から2年）。期限切れで消えた分は EXPIRE として履歴に残す（自動なので作った人は空）
ALTER TYPE "PaidLeaveEventType" ADD VALUE 'EXPIRE';
ALTER TABLE "PaidLeaveEvent" ALTER COLUMN "createdByUserId" DROP NOT NULL;
ALTER TABLE "PaidLeaveEvent" ADD COLUMN "expiresOn" DATE;
ALTER TABLE "PaidLeaveEvent" ADD COLUMN "usedFrom" DATE;
