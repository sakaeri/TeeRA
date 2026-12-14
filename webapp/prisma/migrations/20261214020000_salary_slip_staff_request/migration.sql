ALTER TYPE "SalarySlipStatus" ADD VALUE 'REQUESTED';
ALTER TYPE "SalarySlipStatus" ADD VALUE 'INVOICED';
ALTER TABLE "StaffInvoice" ADD COLUMN "sourceSalarySlipId" TEXT;
CREATE UNIQUE INDEX "StaffInvoice_sourceSalarySlipId_key" ON "StaffInvoice"("sourceSalarySlipId");
ALTER TABLE "StaffInvoice" ADD CONSTRAINT "StaffInvoice_sourceSalarySlipId_fkey" FOREIGN KEY ("sourceSalarySlipId") REFERENCES "SalarySlip"("id") ON DELETE SET NULL ON UPDATE CASCADE;
