-- シフトの備考をスタッフにも見せるか（足すだけ。前に書いた備考は社内メモかもしれないので、見せないまま）
ALTER TABLE "Shift" ADD COLUMN "noteForStaff" BOOLEAN NOT NULL DEFAULT false;
