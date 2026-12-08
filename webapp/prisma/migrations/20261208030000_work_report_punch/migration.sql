-- 元の打刻時刻と打刻の方法（打刻／QR）。既存の報告は元の打刻時刻が無いので clockTracked=false にし、これから作る報告は true
ALTER TABLE "WorkReport" ADD COLUMN IF NOT EXISTS "clockInPunchedAt" TIMESTAMP(3);
ALTER TABLE "WorkReport" ADD COLUMN IF NOT EXISTS "clockOutPunchedAt" TIMESTAMP(3);
ALTER TABLE "WorkReport" ADD COLUMN IF NOT EXISTS "clockInVia" TEXT;
ALTER TABLE "WorkReport" ADD COLUMN IF NOT EXISTS "clockOutVia" TEXT;
ALTER TABLE "WorkReport" ADD COLUMN IF NOT EXISTS "clockTracked" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "WorkReport" ALTER COLUMN "clockTracked" SET DEFAULT true;
