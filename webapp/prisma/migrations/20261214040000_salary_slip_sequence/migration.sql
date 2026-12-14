-- 週払い：同じ月に何枚も支払明細を作れるようにする
ALTER TABLE "SalarySlip" ADD COLUMN "sequence" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "SalarySlip" ADD COLUMN "periodEnd" TEXT;

DROP INDEX "SalarySlip_companyId_staffUserId_targetMonth_key";
CREATE UNIQUE INDEX "SalarySlip_companyId_staffUserId_targetMonth_sequence_key" ON "SalarySlip"("companyId", "staffUserId", "targetMonth", "sequence");
