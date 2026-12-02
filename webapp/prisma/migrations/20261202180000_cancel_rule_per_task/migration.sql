-- キャンセル規定を業務内容ごとに決める形にする。
-- 依頼主共通の規定（ClientCancelRule）がある依頼主は、まだ業務内容ごとの規定を持たない業務内容に、その内容を写す。
-- （共通の規定は、単価に登録していない業務内容のシフトのために残す。何度流しても同じ結果になる）
UPDATE "CompanyPlacementRate" AS r
SET "cancelRuleOverride" = true,
    "cancelPolicy" = c."cancelPolicy",
    "cancelDeadlineDaysBefore" = c."cancelDeadlineDaysBefore",
    "cancelDeadlineTime" = c."cancelDeadlineTime",
    "cancelFeeAmount" = c."cancelFeeAmount",
    "cancelStaffHandling" = c."cancelStaffHandling",
    "cancelStaffPayMode" = c."cancelStaffPayMode",
    "cancelStaffPayValue" = c."cancelStaffPayValue"
FROM "ClientCancelRule" AS c
WHERE c."companyId" = r."companyId"
  AND c."companyRelationshipId" = r."companyRelationshipId"
  AND r."cancelRuleOverride" = false;
