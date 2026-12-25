"use server";

import { revalidatePath } from "next/cache";
import { requireCompanyAdminOrEditor } from "@/lib/auth/session";
import { canManage } from "@/lib/auth/permissions";
import { prisma } from "@/lib/prisma";
import { createPromoItem, updatePromoItem, deletePromoItem, markRedemptionShipped, movePromoItem } from "@/lib/domain/promo";

// ポイントは1以上、在庫は0以上の整数だけ（マイナスだと、交換するたびにポイントが増えてしまう）
function assertPromoNumbers(input: { pointsCost?: number; stock?: number }) {
  const ok = (v: number | undefined, min: number) => v === undefined || (Number.isInteger(v) && v >= min && v <= 10_000_000);
  if (!ok(input.pointsCost, 1) || !ok(input.stock, 0)) throw new Error("invalid_number");
}

export async function createPromoItemAction(input: {
  imageUrls: string[];
  name: string;
  pointsCost: number;
  stock: number;
  description?: string;
  visibility?: "OWN_STAFF" | "PUBLIC";
  // 「お酒・たばこ・医薬品・金券など、登録できない商品ではありません」に✅したか
  prohibitedItemsChecked: boolean;
}) {
  const { userId, membership } = await requireCompanyAdminOrEditor();
  if (!canManage(membership)) throw new Error("forbidden");
  const { prohibitedItemsChecked, ...rest } = input;
  if (!prohibitedItemsChecked) throw new Error("登録できない商品ではないことを確認してください。");

  assertPromoNumbers(rest);
  await createPromoItem({ ...rest, companyId: membership.companyId, prohibitedItemsCheckedByUserId: userId });
  revalidatePath("/company");
}

export async function updatePromoItemAction(
  id: string,
  changes: Partial<{
    imageUrls: string[];
    name: string;
    pointsCost: number;
    stock: number;
    description: string;
    visibility: "OWN_STAFF" | "PUBLIC";
  }>,
) {
  const { membership } = await requireCompanyAdminOrEditor();
  const item = await prisma.promoItem.findUniqueOrThrow({ where: { id } });
  if (item.companyId !== membership.companyId || !canManage(membership)) throw new Error("forbidden");

  assertPromoNumbers(changes);
  const { imageUrls, name, pointsCost, stock, description, visibility } = changes;
  await updatePromoItem(id, { imageUrls, name, pointsCost, stock, description, visibility });
  revalidatePath("/company");
}

export async function deletePromoItemAction(id: string): Promise<{ error: string | null }> {
  const { membership } = await requireCompanyAdminOrEditor();
  const item = await prisma.promoItem.findUniqueOrThrow({ where: { id } });
  if (item.companyId !== membership.companyId || !canManage(membership)) throw new Error("forbidden");

  try {
    await deletePromoItem(id);
  } catch (e) {
    if (e instanceof Error && e.message === "has_pending_orders") {
      return { error: "まだ送っていない注文があるので、発送してから削除してください。交換を止めたい時は、在庫数を0にしてください。" };
    }
    throw e;
  }
  revalidatePath("/company");
  return { error: null };
}

export async function movePromoItemAction(id: string, direction: "up" | "down") {
  const { membership } = await requireCompanyAdminOrEditor();
  const item = await prisma.promoItem.findUniqueOrThrow({ where: { id } });
  if (item.companyId !== membership.companyId || !canManage(membership)) throw new Error("forbidden");

  await movePromoItem(membership.companyId, id, direction === "up" ? "up" : "down");
  revalidatePath("/company");
  revalidatePath("/staff/points");
}

export async function markRedemptionShippedAction(redemptionId: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  const redemption = await prisma.promoRedemption.findUniqueOrThrow({
    where: { id: redemptionId },
    include: { promoItem: true },
  });
  if (redemption.promoItem.companyId !== membership.companyId || !canManage(membership)) {
    throw new Error("forbidden");
  }

  await markRedemptionShipped(redemptionId);
  revalidatePath("/company");
}
