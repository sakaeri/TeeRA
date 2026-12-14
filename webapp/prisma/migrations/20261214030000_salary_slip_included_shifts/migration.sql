-- 前の月までに明細に入っていなかった勤務を、この明細に入れたもの（shiftIdの一覧）
ALTER TABLE "SalarySlip" ADD COLUMN "includedShiftIds" JSONB NOT NULL DEFAULT '[]';
