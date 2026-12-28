-- 給料明細・業務委託の請求書の「振込済み」と、依頼主への請求書の「入金済み」（足すだけ）
ALTER TABLE "SalarySlip" ADD COLUMN "paidAt" TIMESTAMP(3), ADD COLUMN "paidAmount" INTEGER, ADD COLUMN "paidByUserId" TEXT;
ALTER TABLE "StaffInvoice" ADD COLUMN "paidAt" TIMESTAMP(3), ADD COLUMN "paidAmount" INTEGER, ADD COLUMN "paidByUserId" TEXT;
ALTER TABLE "Invoice" ADD COLUMN "paidAt" TIMESTAMP(3), ADD COLUMN "paidAmount" INTEGER, ADD COLUMN "paidByUserId" TEXT;
