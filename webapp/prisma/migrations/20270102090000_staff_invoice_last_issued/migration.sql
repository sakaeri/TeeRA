-- スタッフが発行した請求書を会社が直している間の、前に発行した内容の控え（足すだけ）
ALTER TABLE "StaffInvoice" ADD COLUMN "lastIssued" JSONB;
