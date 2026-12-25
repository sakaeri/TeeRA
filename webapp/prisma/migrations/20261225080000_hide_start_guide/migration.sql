-- ホームの「はじめに」を✕で消した日時
ALTER TABLE "Company" ADD COLUMN "startGuideHiddenAt" TIMESTAMP(3);

-- 仮アカウントを本アカウントと連携した時に、前の（もう無い）IDのまま残っていた
-- 「手当の対象スタッフ」「収支のチーム」を、連携した本人のIDに直す
UPDATE "Allowance" a
SET "staffUserIds" = (
  SELECT jsonb_agg(COALESCE((
    SELECT i."usedByUserId" FROM "InviteToken" i
    WHERE i."upgradeProxyUserId" = e.v AND i."companyId" = a."companyId" AND i."usedByUserId" IS NOT NULL
    ORDER BY i."usedAt" DESC LIMIT 1
  ), e.v))
  FROM jsonb_array_elements_text(a."staffUserIds") AS e(v)
)
WHERE jsonb_typeof(a."staffUserIds") = 'array' AND EXISTS (
  SELECT 1 FROM "InviteToken" i
  WHERE i."companyId" = a."companyId" AND i."usedByUserId" IS NOT NULL AND a."staffUserIds" ? i."upgradeProxyUserId"
);

UPDATE "StaffFinanceTeam" f
SET "staffUserId" = i."usedByUserId"
FROM "InviteToken" i
WHERE i."upgradeProxyUserId" = f."staffUserId" AND i."companyId" = f."companyId" AND i."usedByUserId" IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM "StaffFinanceTeam" g
    WHERE g."companyId" = f."companyId" AND g."staffUserId" = i."usedByUserId" AND g."fromMonth" = f."fromMonth"
  );
