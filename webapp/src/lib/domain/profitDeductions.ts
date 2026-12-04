import { prisma } from "@/lib/prisma";

// 収支で「利益から◯％」を引く項目。会社ごとに名前と率を決める（本部の管理者だけが変えられる）。
// 利益が0以下のチームからは引かない。
export type ProfitDeductionView = { id: string; name: string; rateBp: number };

export async function listProfitDeductions(companyId: string): Promise<ProfitDeductionView[]> {
  return prisma.profitDeduction.findMany({
    where: { companyId },
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true, rateBp: true },
  });
}

export async function addProfitDeduction(companyId: string, input: { name: string; percent: number }) {
  const name = input.name.trim().slice(0, 50);
  const rateBp = Math.round(Number(input.percent) * 100);
  if (!name) throw new Error("empty_name");
  if (!Number.isFinite(rateBp) || rateBp <= 0 || rateBp > 10000) throw new Error("invalid_rate");
  if ((await prisma.profitDeduction.count({ where: { companyId } })) >= 10) throw new Error("too_many");
  return prisma.profitDeduction.create({ data: { companyId, name, rateBp }, select: { id: true } });
}

export async function deleteProfitDeduction(companyId: string, id: string) {
  await prisma.profitDeduction.deleteMany({ where: { id, companyId } });
}
