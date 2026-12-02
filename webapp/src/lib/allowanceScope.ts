// 手当を使う勤務先・対象のスタッフ（空＝すべて）。画面とサーバーの両方で使う

export const INHOUSE_WORKPLACE_KEY = "INHOUSE";

export type AllowanceScope = { workplaceKeys?: string[]; staffUserIds?: string[] };

// 勤務先の目印（依頼主の取引先ID。自社は"INHOUSE"）
export function workplaceKeyOf(companyRelationshipId: string | null | undefined) {
  return companyRelationshipId || INHOUSE_WORKPLACE_KEY;
}

// その勤務（勤務先・スタッフ）で使える手当か。staffUserIdを渡さなければ勤務先だけで見る
export function allowanceAppliesTo(
  a: AllowanceScope,
  ctx: { companyRelationshipId: string | null | undefined; staffUserId?: string | null },
) {
  const workplaces = a.workplaceKeys ?? [];
  if (workplaces.length > 0 && !workplaces.includes(workplaceKeyOf(ctx.companyRelationshipId))) return false;
  const staff = a.staffUserIds ?? [];
  if (ctx.staffUserId && staff.length > 0 && !staff.includes(ctx.staffUserId)) return false;
  return true;
}

export function stringIds(value: unknown): string[] {
  return Array.isArray(value) ? Array.from(new Set(value.filter((v): v is string => typeof v === "string" && v.length > 0))).slice(0, 500) : [];
}
