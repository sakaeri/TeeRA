"use server";

import { revalidatePath } from "next/cache";
import { requireCompanyAdminOrEditor } from "@/lib/auth/session";
import { canManage } from "@/lib/auth/permissions";
import { prisma } from "@/lib/prisma";
import { createPromoItem, updatePromoItem, deletePromoItem, markRedemptionShipped, movePromoItem } from "@/lib/domain/promo";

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

  await updatePromoItem(id, changes);
  revalidatePath("/company");
}

export async function deletePromoItemAction(id: string) {
  const { membership } = await requireCompanyAdminOrEditor();
  const item = await prisma.promoItem.findUniqueOrThrow({ where: { id } });
  if (item.companyId !== membership.companyId || !canManage(membership)) throw new Error("forbidden");

  await deletePromoItem(id);
  revalidatePath("/company");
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
