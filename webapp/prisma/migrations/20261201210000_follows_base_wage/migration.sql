-- スタッフの単価に「基本給と同じ」
ALTER TABLE "StaffTaskRate" ADD COLUMN IF NOT EXISTS "followsBaseWage" BOOLEAN NOT NULL DEFAULT false;

-- 今まで「基本給のままでいい（次から聞かない）」にしていた業務内容は、そのスタッフが実際に働いた
-- 勤務先×業務内容ごとに「基本給と同じ」の単価として作っておく（もう一度聞かれないように）
INSERT INTO "StaffTaskRate" (id, "companyId", "staffUserId", "taskName", "companyRelationshipId", "createdAt", "followsBaseWage")
SELECT gen_random_uuid()::text, x."companyId", x."staffUserId", x."taskName", x."companyRelationshipId", now(), true
FROM (
  SELECT DISTINCT m."companyId", m."userId" AS "staffUserId", t.name AS "taskName", s."companyRelationshipId"
  FROM "CompanyMembership" m
  CROSS JOIN LATERAL jsonb_array_elements_text(
    CASE WHEN jsonb_typeof(m."baseWageTaskNames"::jsonb) = 'array' THEN m."baseWageTaskNames"::jsonb ELSE '[]'::jsonb END
  ) AS t(name)
  JOIN "Shift" s ON s."companyId" = m."companyId" AND s."staffUserId" = m."userId"
  LEFT JOIN "WorkReport" w ON w."shiftId" = s.id
  WHERE COALESCE(w."taskName", s."taskName") = t.name
) x
WHERE NOT EXISTS (
  SELECT 1 FROM "StaffTaskRate" r
  WHERE r."companyId" = x."companyId" AND r."staffUserId" = x."staffUserId" AND r."taskName" = x."taskName"
    AND r."companyRelationshipId" IS NOT DISTINCT FROM x."companyRelationshipId"
);

-- 名前だけの行（単価が一度も入っていない行）で、「基本給のままでいい」にしていた業務内容のものも「基本給と同じ」にする
UPDATE "StaffTaskRate" r SET "followsBaseWage" = true
FROM "CompanyMembership" m
WHERE m."companyId" = r."companyId" AND m."userId" = r."staffUserId"
  AND jsonb_typeof(m."baseWageTaskNames"::jsonb) = 'array'
  AND m."baseWageTaskNames"::jsonb ? r."taskName"
  AND NOT EXISTS (SELECT 1 FROM "StaffTaskRateVersion" v WHERE v."staffTaskRateId" = r.id);
