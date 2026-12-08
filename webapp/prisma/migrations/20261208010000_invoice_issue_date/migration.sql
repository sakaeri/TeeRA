-- 請求書のPDFに載せる発行日（"YYYY-MM-DD"）。空なら発行した日
ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "issueDate" TEXT;
