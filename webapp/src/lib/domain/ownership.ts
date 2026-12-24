import { prisma } from "@/lib/prisma";

// 画面から渡されたIDが自社のものかを確かめる。画面の選択肢には自社のものしか
// 出ないが、サーバーアクションは任意のIDで呼べるため、他社のIDはここで弾く。

export async function assertTeamsOwnedByCompany(companyId: string, teamIds: (string | null | undefined)[]) {
  const ids = [...new Set(teamIds.filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return;
  const count = await prisma.team.count({ where: { id: { in: ids }, companyId } });
  if (count !== ids.length) throw new Error("forbidden");
}

export async function assertUserInCompany(companyId: string, userId: string) {
  const membership = await prisma.companyMembership.findUnique({
    where: { userId_companyId: { userId, companyId } },
    select: { id: true },
  });
  if (!membership) throw new Error("forbidden");
}

// 自社が派遣元になっている取引先か（シフト・単価・契約書の勤務先に使えるもの）
export async function assertClientOfCompany(companyId: string, companyRelationshipId: string | null | undefined) {
  if (!companyRelationshipId) return;
  const rel = await prisma.companyRelationship.findFirst({
    where: { id: companyRelationshipId, agencyCompanyId: companyId },
    select: { id: true },
  });
  if (!rel) throw new Error("forbidden");
}
