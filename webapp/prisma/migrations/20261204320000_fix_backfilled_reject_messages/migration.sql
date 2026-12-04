-- 20261204280000 で取り込んだ「これまでの差し戻し」（id が wrm_rej_ で始まるもの）の直し。
-- 承認者・承認日時（無ければ更新日時）を差し戻した人・日時として入れていたが、その後に出し直し・承認
-- （スタッフの確認を含む）があると上書きされていて、差し戻した人・日時ではない（スタッフの名前や確認した日時が出ていた）。
-- 今も差し戻し中のもの以外は、差し戻した人は分からないので空にし、並び順のために出し直し・修正・承認の
-- 直前に置く（画面では日時を出さない）。何度流しても同じ結果になる。
UPDATE "WorkReportMessage" m
SET "userId" = NULL,
    "createdAt" = LEAST(
      m."createdAt",
      LEAST(
        COALESCE(r."submittedAt", m."createdAt"),
        COALESCE(r."correctedAt", m."createdAt"),
        COALESCE(r."approvedAt", m."createdAt")
      ) - INTERVAL '1 second'
    )
FROM "WorkReport" r
WHERE r."id" = m."workReportId"
  AND m."id" LIKE 'wrm_rej_%'
  AND r."approvalStatus" <> 'REJECTED';
