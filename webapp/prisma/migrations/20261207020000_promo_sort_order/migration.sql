-- 販促品の並び順（会社が↑↓で並べ替え）。今までと同じ「登録が古い順」で番号を振る
ALTER TABLE "PromoItem" ADD COLUMN IF NOT EXISTS "sortOrder" INTEGER NOT NULL DEFAULT 0;

UPDATE "PromoItem" p
SET "sortOrder" = r.rn
FROM (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY "companyId" ORDER BY "createdAt" ASC, id ASC) AS rn
  FROM "PromoItem"
) r
WHERE p.id = r.id AND p."sortOrder" = 0;
