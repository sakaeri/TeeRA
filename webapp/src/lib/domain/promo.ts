import "server-only";
import { prisma } from "@/lib/prisma";
import { promoImageColumns } from "@/lib/promoImages";
import { countPointEligibleApprovedReports } from "@/lib/domain/workReports";

export async function listPromoItems(companyId: string) {
  return prisma.promoItem.findMany({ where: { companyId }, orderBy: PROMO_ORDER });
}

// 会社が決めた並び順（同じ番号なら古い順）
const PROMO_ORDER = [{ sortOrder: "asc" as const }, { createdAt: "asc" as const }];

// 販促品を1つ上／下に動かす。並びを振り直してから隣と入れ替える
export async function movePromoItem(companyId: string, id: string, direction: "up" | "down") {
  const items = await prisma.promoItem.findMany({ where: { companyId }, orderBy: PROMO_ORDER, select: { id: true } });
  const ids = items.map((i) => i.id);
  const from = ids.indexOf(id);
  const to = direction === "up" ? from - 1 : from + 1;
  if (from < 0 || to < 0 || to >= ids.length) return;
  [ids[from], ids[to]] = [ids[to], ids[from]];
  await prisma.$transaction(ids.map((itemId, idx) => prisma.promoItem.update({ where: { id: itemId }, data: { sortOrder: idx + 1 } })));
}

// 販促品の掲載先。OWN_STAFF＝自社のスタッフだけが見られる／PUBLIC＝フリー掲載（TeeRAのスタッフなら誰でも交換できる）
export type PromoVisibility = "OWN_STAFF" | "PUBLIC";
export function normalizeVisibility(v: unknown): PromoVisibility {
  return v === "PUBLIC" ? "PUBLIC" : "OWN_STAFF";
}

// スタッフのポイント画面に出す販促品：今の所属先の分（自社スタッフのみ・フリー掲載とも）と、
// ほかの会社がフリー掲載にしている分（出している会社の名前つき）
export async function listPromoItemsForStaff(activeCompanyId: string) {
  const [own, others] = await Promise.all([
    prisma.promoItem.findMany({ where: { companyId: activeCompanyId }, orderBy: PROMO_ORDER }),
    prisma.promoItem.findMany({
      where: { visibility: "PUBLIC", companyId: { not: activeCompanyId } },
      include: { company: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
    }),
  ]);
  return { own, others };
}

export async function createPromoItem(params: {
  companyId: string;
  imageUrls: string[];
  name: string;
  pointsCost: number;
  stock: number;
  description?: string;
  visibility?: PromoVisibility;
  prohibitedItemsCheckedByUserId?: string;
}) {
  const { imageUrls, visibility, prohibitedItemsCheckedByUserId, ...rest } = params;
  // 新しい商品はいちばん下に足す
  const last = await prisma.promoItem.aggregate({ where: { companyId: params.companyId }, _max: { sortOrder: true } });
  return prisma.promoItem.create({
    data: {
      ...rest,
      sortOrder: (last._max.sortOrder ?? 0) + 1,
      visibility: normalizeVisibility(visibility),
      ...promoImageColumns(imageUrls),
      ...(prohibitedItemsCheckedByUserId ? { prohibitedItemsCheckedAt: new Date(), prohibitedItemsCheckedByUserId } : {}),
    },
  });
}

export async function updatePromoItem(
  id: string,
  changes: Partial<{
    imageUrls: string[];
    name: string;
    pointsCost: number;
    stock: number;
    description: string;
    visibility: PromoVisibility;
  }>,
) {
  const { imageUrls, visibility, ...rest } = changes;
  return prisma.promoItem.update({
    where: { id },
    data: {
      ...rest,
      ...(visibility ? { visibility: normalizeVisibility(visibility) } : {}),
      ...(imageUrls ? promoImageColumns(imageUrls) : {}),
    },
  });
}

export async function deletePromoItem(id: string) {
  return prisma.promoItem.delete({ where: { id } });
}

export async function getStaffPointsBalance(staffUserId: string) {
  const latest = await prisma.staffPointsLedgerEntry.findFirst({
    where: { staffUserId },
    orderBy: { createdAt: "desc" },
  });
  return latest?.balanceAfter ?? 0;
}

// TeeRAメンバーのランク（ブロンズ/シルバー/ゴールド）— 承認済み業務報告の
// 累計件数のみで決まる。thresholdはそのランクの終わり（=次のランクの開始）。
const RANKS = [
  { name: "ブロンズ", rate: 1, start: 0, threshold: 300 },
  { name: "シルバー", rate: 2, start: 300, threshold: 600 },
  { name: "ゴールド", rate: 3, start: 600, threshold: null as number | null },
] as const;

// Tier progress toward the NEXT accrual rate (1pt for the 1st-300th approved
// WORKED report, 2pt for 301st-600th, 3pt for 601st+ — permission-rules-memo
// item ④). This tracks report count, not point balance.
export async function getStaffTierProgress(staffUserId: string) {
  // 会社が代わりに入力した報告（ポイントが付かない分）は数えない
  const approvedCount = await countPointEligibleApprovedReports(prisma, staffUserId);

  const rankIndex = approvedCount < 300 ? 0 : approvedCount < 600 ? 1 : 2;
  const rank = RANKS[rankIndex];
  const nextRank = RANKS[rankIndex + 1] ?? null;

  return {
    approvedCount,
    rankName: rank.name,
    rankLevel: rankIndex + 1,
    currentRate: rank.rate,
    tierStart: rank.start,
    tierThreshold: rank.threshold,
    nextRankName: nextRank?.name ?? null,
  };
}

export async function redeemPromoItem(params: {
  promoItemId: string;
  staffUserId: string;
  shippingAddress: string;
  shippingPhone: string;
  shippingRecipientName: string;
  shippingPostalCode: string;
}) {
  try {
    return await redeemPromoItemTx(params);
  } catch (error) {
    // ポイント残高はCompany.teeBalanceのような単一のミュータブルな列を
    // 持たず、最新の台帳行から都度計算するため、在庫のようなWHERE条件付き
    // updateManyでは同時実行を防げない（同じ残高を2件のリクエストが同時に
    // 読んでしまう）。SERIALIZABLE分離レベルにすると、Postgresが同じ台帳を
    // 読んで書き込む2つのトランザクションの競合をP2034（シリアライズ失敗）
    // として検知してくれるので、片方だけ弾く形で二重交換を防ぐ。
    if (error && typeof error === "object" && "code" in error && error.code === "P2034") {
      throw new Error("redeem_conflict");
    }
    throw error;
  }
}

async function redeemPromoItemTx(params: {
  promoItemId: string;
  staffUserId: string;
  shippingAddress: string;
  shippingPhone: string;
  shippingRecipientName: string;
  shippingPostalCode: string;
}) {
  return prisma.$transaction(
    async (tx) => {
      const item = await tx.promoItem.findUniqueOrThrow({ where: { id: params.promoItemId } });
      // 自社スタッフのみの販促品は、その会社に所属しているスタッフだけが交換できる
      if (item.visibility !== "PUBLIC") {
        const member = await tx.companyMembership.findFirst({
          where: { userId: params.staffUserId, companyId: item.companyId },
          select: { id: true },
        });
        if (!member) throw new Error("not_available");
      }
      if (item.stock <= 0) throw new Error("out_of_stock");

      const latest = await tx.staffPointsLedgerEntry.findFirst({
        where: { staffUserId: params.staffUserId },
        orderBy: { createdAt: "desc" },
      });
      const balance = latest?.balanceAfter ?? 0;
      if (balance < item.pointsCost) throw new Error("insufficient_points");

      // 在庫の減算はread→checkの後にwriteする形だと、2人が同時に最後の1個へ
      // 交換した場合に両方成功して売り越しになる（TOCTOU）。updateManyの
      // WHERE条件（stock>0のまま）で条件付き更新にし、Postgresの行ロックに
      // より後勝ちの更新は先勝ちのCOMMIT後に再評価されるため、在庫切れの
      // 場合はcount=0となり確実に検知できる。
      const decremented = await tx.promoItem.updateMany({
        where: { id: item.id, stock: { gt: 0 } },
        data: { stock: { decrement: 1 } },
      });
      if (decremented.count === 0) throw new Error("out_of_stock");

      // Remember the address for next time, and snapshot it onto this order so a
      // later change doesn't retroactively alter an already-placed order.
      await tx.user.update({
        where: { id: params.staffUserId },
        data: {
          address: params.shippingAddress,
          phoneNumber: params.shippingPhone,
          shippingRecipientName: params.shippingRecipientName,
          postalCode: params.shippingPostalCode,
        },
      });

      const redemption = await tx.promoRedemption.create({
        data: {
          promoItemId: item.id,
          staffUserId: params.staffUserId,
          pointsSpent: item.pointsCost,
          shippingAddress: params.shippingAddress,
          shippingPhone: params.shippingPhone,
          shippingRecipientName: params.shippingRecipientName,
          shippingPostalCode: params.shippingPostalCode,
        },
      });

      await tx.staffPointsLedgerEntry.create({
        data: {
          staffUserId: params.staffUserId,
          type: "REDEEM_PROMO",
          points: -item.pointsCost,
          balanceAfter: balance - item.pointsCost,
          relatedRedemptionId: redemption.id,
        },
      });

      return redemption;
    },
    { isolationLevel: "Serializable" },
  );
}

export async function markRedemptionShipped(redemptionId: string) {
  return prisma.promoRedemption.update({
    where: { id: redemptionId },
    data: { status: "SHIPPED", shippedAt: new Date() },
  });
}

export async function listRedemptionsForCompany(companyId: string) {
  const rows = await prisma.promoRedemption.findMany({
    where: { promoItem: { companyId } },
    include: { promoItem: true, staff: { include: { companyMemberships: { where: { companyId }, select: { id: true } } } } },
    orderBy: { createdAt: "desc" },
  });
  // 自社のスタッフでない人（フリー掲載の販促品を交換した、ほかの会社のスタッフ）
  return rows.map((r) => ({ ...r, external: r.staff.companyMemberships.length === 0 }));
}

export async function listRedemptionsForStaff(staffUserId: string) {
  return prisma.promoRedemption.findMany({
    where: { staffUserId },
    include: { promoItem: true },
    orderBy: { createdAt: "desc" },
  });
}
