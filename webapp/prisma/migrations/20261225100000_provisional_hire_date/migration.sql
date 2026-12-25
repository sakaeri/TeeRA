-- 雇用契約書の開始日から仮に入れた入社日かどうか。
-- すでに契約書があるスタッフの分は、確認用のビルドで本番のデータを書き換えないよう、ここでは入れない
-- （毎朝の処理 src/lib/domain/paidLeave.ts の fillMissingHireDates で入れる）
ALTER TABLE "CompanyMembership" ADD COLUMN "hireDateProvisional" BOOLEAN NOT NULL DEFAULT false;
