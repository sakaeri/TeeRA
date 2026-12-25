import "server-only";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { allowanceAppliesTo, INHOUSE_WORKPLACE_KEY, stringIds } from "@/lib/allowanceScope";

// 手当（帯同手当・チップなど）。名前は会社が自由に作り、勤務（シフト）ごとに付ける。
// ・給料明細・スタッフの請求書：付けた手当がそのまま行になる（スタッフに払う金額）
// ・依頼主への請求書：「請求する」にした手当だけが行になる（依頼主に請求する金額）
// 付けた時点の金額を勤務ごとに持つので、あとで手当の金額を変えても付けた分は変わらない。

export type AllowanceUsage = "SHIFT" | "INVOICE";

export type AllowanceInput = {
  name: string;
  // 使う所（SHIFT＝勤務に付ける／INVOICE＝業務委託の請求書で選ぶ）。無ければSHIFT
  usage?: AllowanceUsage;
  amountType: "FIXED" | "VARIABLE";
  staffAmount: number | null;
  // 給料から引くもの（食堂の利用など）
  isDeduction?: boolean;
  billToClient: boolean;
  clientAmount: number | null;
  staffCanReport: boolean;
  // 使う勤務先（取引先ID・自社は"INHOUSE"）・対象のスタッフ。空＝すべて
  workplaceKeys?: string[];
  staffUserIds?: string[];
};

export type AllowanceView = {
  id: string;
  name: string;
  usage: AllowanceUsage;
  amountType: "FIXED" | "VARIABLE";
  staffAmount: number | null;
  isDeduction: boolean;
  billToClient: boolean;
  clientAmount: number | null;
  staffCanReport: boolean;
  workplaceKeys: string[];
  staffUserIds: string[];
  archived: boolean;
};

export class AllowanceError extends Error {}

function toView(a: {
  id: string;
  name: string;
  usage: string;
  amountType: string;
  staffAmount: number | null;
  isDeduction: boolean;
  billToClient: boolean;
  clientAmount: number | null;
  staffCanReport: boolean;
  workplaceKeys: unknown;
  staffUserIds: unknown;
  archivedAt: Date | null;
}): AllowanceView {
  return {
    id: a.id,
    name: a.name,
    usage: a.usage === "INVOICE" ? "INVOICE" : "SHIFT",
    amountType: a.amountType === "VARIABLE" ? "VARIABLE" : "FIXED",
    staffAmount: a.staffAmount,
    isDeduction: a.isDeduction,
    billToClient: a.billToClient,
    clientAmount: a.clientAmount,
    staffCanReport: a.staffCanReport,
    workplaceKeys: stringIds(a.workplaceKeys),
    staffUserIds: stringIds(a.staffUserIds),
    archived: a.archivedAt !== null,
  };
}

// ふだんは勤務に付ける手当だけ（請求書で選ぶものは勤務に付けない）。設定画面は allUsages で全部
export async function listAllowances(companyId: string, opts: { includeArchived?: boolean; allUsages?: boolean } = {}) {
  const rows = await prisma.allowance.findMany({
    where: { companyId, ...(opts.includeArchived ? {} : { archivedAt: null }), ...(opts.allUsages ? {} : { usage: "SHIFT" }) },
    orderBy: { createdAt: "asc" },
  });
  return rows.map(toView);
}

function validate(input: AllowanceInput) {
  const name = input.name.trim().slice(0, 40);
  const isDeduction = Boolean(input.isDeduction);
  const usage: AllowanceUsage = input.usage === "INVOICE" ? "INVOICE" : "SHIFT";
  if (!name) throw new AllowanceError(isDeduction ? "名前を入れてください" : "手当の名前を入れてください");
  const amountType = input.amountType === "VARIABLE" ? "VARIABLE" : "FIXED";
  const staffAmount = amountType === "FIXED" ? Math.round(Number(input.staffAmount)) : null;
  if (amountType === "FIXED" && (!Number.isFinite(staffAmount) || staffAmount! <= 0)) {
    throw new AllowanceError("金額を入れてください");
  }
  // 引くもの（食堂の利用など）でbillToClientなら、依頼主の請求書からも引く（clientAmountは正の数で持ち、請求書でマイナスにする）
  // 請求書で選ぶものは勤務に付かないので、依頼主への請求・業務報告で選ぶかは使わない
  const billToClient = usage === "SHIFT" && Boolean(input.billToClient);
  const clientAmount =
    amountType === "FIXED" && billToClient && input.clientAmount != null && Number(input.clientAmount) > 0
      ? Math.round(Number(input.clientAmount))
      : null;
  return {
    name,
    usage,
    amountType,
    staffAmount,
    isDeduction,
    billToClient,
    clientAmount,
    staffCanReport: usage === "SHIFT" && Boolean(input.staffCanReport),
  };
}

// 使う勤務先・対象のスタッフは、この会社の取引先・スタッフだけに絞る
async function validScope(companyId: string, input: AllowanceInput) {
  // 請求書で選ぶものは勤務先で絞らない（対象のスタッフだけ）
  const keys = input.usage === "INVOICE" ? [] : stringIds(input.workplaceKeys);
  const staff = stringIds(input.staffUserIds);
  const [rels, members] = await Promise.all([
    keys.length
      ? prisma.companyRelationship.findMany({ where: { id: { in: keys }, agencyCompanyId: companyId }, select: { id: true } })
      : [],
    staff.length ? prisma.companyMembership.findMany({ where: { companyId, userId: { in: staff } }, select: { userId: true } }) : [],
  ]);
  const relIds = new Set(rels.map((r) => r.id));
  const memberIds = new Set(members.map((m) => m.userId));
  return {
    workplaceKeys: keys.filter((k) => k === INHOUSE_WORKPLACE_KEY || relIds.has(k)),
    staffUserIds: staff.filter((id) => memberIds.has(id)),
  };
}

export async function createAllowance(companyId: string, input: AllowanceInput) {
  const data = { ...validate(input), ...(await validScope(companyId, input)) };
  const dup = await prisma.allowance.findFirst({ where: { companyId, name: data.name, archivedAt: null }, select: { id: true } });
  if (dup) throw new AllowanceError("同じ名前のものがあります");
  return toView(await prisma.allowance.create({ data: { companyId, ...data } }));
}

// 内容を変える（もう付けた勤務の金額は変わらない）
export async function updateAllowance(companyId: string, allowanceId: string, input: AllowanceInput) {
  const data = { ...validate(input), ...(await validScope(companyId, input)) };
  const dup = await prisma.allowance.findFirst({
    where: { companyId, name: data.name, archivedAt: null, id: { not: allowanceId } },
    select: { id: true },
  });
  if (dup) throw new AllowanceError("同じ名前のものがあります");
  const existing = await prisma.allowance.findFirstOrThrow({ where: { id: allowanceId, companyId } });
  return toView(await prisma.allowance.update({ where: { id: existing.id }, data }));
}

// しまう（選ぶ候補に出さない）・戻す
export async function setAllowanceArchived(companyId: string, allowanceId: string, archived: boolean) {
  const existing = await prisma.allowance.findFirstOrThrow({ where: { id: allowanceId, companyId } });
  await prisma.allowance.update({ where: { id: existing.id }, data: { archivedAt: archived ? new Date() : null } });
}

// 勤務に付ける手当の選び方（固定の手当はIDだけ、毎回入れる手当は金額も）
export type ShiftAllowanceInput = { allowanceId: string; amount?: number | null };

export type ShiftAllowanceView = {
  allowanceId: string;
  name: string;
  amount: number;
  clientAmount: number | null;
  // 給料から引くもの（食堂の利用など）
  isDeduction: boolean;
};

export async function listShiftAllowances(shiftIds: string[]) {
  const map = new Map<string, ShiftAllowanceView[]>();
  if (shiftIds.length === 0) return map;
  const rows = await prisma.shiftAllowance.findMany({
    where: { shiftId: { in: shiftIds } },
    include: { allowance: { select: { name: true, isDeduction: true } } },
    orderBy: { createdAt: "asc" },
  });
  for (const r of rows) {
    map.set(r.shiftId, [
      ...(map.get(r.shiftId) ?? []),
      { allowanceId: r.allowanceId, name: r.allowance.name, amount: r.amount, clientAmount: r.clientAmount, isDeduction: r.allowance.isDeduction },
    ]);
  }
  return map;
}

// 勤務に付ける手当を、選んだものにそろえる（選ばなかった手当は外す）。
// byStaff：スタッフが業務報告で選んだ時。スタッフが選べない手当は、会社が付けたものをそのまま残す
export async function setShiftAllowances(params: {
  shiftId: string;
  items: ShiftAllowanceInput[];
  actorUserId: string;
  byStaff?: boolean;
}) {
  const shift = await prisma.shift.findUniqueOrThrow({
    where: { id: params.shiftId },
    select: { id: true, companyId: true, companyRelationshipId: true, staffUserId: true },
  });
  const allowances = await prisma.allowance.findMany({ where: { companyId: shift.companyId, usage: "SHIFT" } });
  const byId = new Map(allowances.map((a) => [a.id, a]));
  const existing = await prisma.shiftAllowance.findMany({ where: { shiftId: shift.id } });
  const existingById = new Map(existing.map((e) => [e.allowanceId, e]));
  // スタッフが触れない手当（会社だけが付ける）は、今の状態を残す
  const editable = (allowanceId: string) => !params.byStaff || Boolean(byId.get(allowanceId)?.staffCanReport);

  const wanted = new Map<string, { amount: number; clientAmount: number | null }>();
  for (const item of params.items) {
    const a = byId.get(String(item.allowanceId));
    if (!a || !editable(a.id)) continue;
    const prev = existingById.get(a.id);
    // しまった手当は、もう付いている時だけ残せる（新しくは付けられない）
    if (a.archivedAt && !prev) continue;
    // スタッフは、この勤務先・自分に使えない手当を新しくは付けられない（会社は例外として付けられる）
    if (params.byStaff && !prev && !allowanceAppliesTo({ workplaceKeys: stringIds(a.workplaceKeys), staffUserIds: stringIds(a.staffUserIds) }, shift)) continue;
    let amount: number;
    if (a.amountType === "VARIABLE") {
      amount = Math.round(Number(item.amount));
      if (!Number.isFinite(amount) || amount <= 0) throw new AllowanceError(`「${a.name}」の金額を入れてください`);
    } else {
      // 決まった金額の手当は、もう付いていれば付けた時の金額のまま
      amount = prev?.amount ?? a.staffAmount ?? 0;
      if (amount <= 0) continue;
    }
    const clientAmount = a.billToClient
      ? a.amountType === "VARIABLE"
        ? amount
        : prev
          ? prev.clientAmount
          : (a.clientAmount ?? amount)
      : null;
    wanted.set(a.id, { amount, clientAmount });
  }

  await prisma.$transaction(async (tx) => {
    for (const e of existing) {
      if (!editable(e.allowanceId)) continue;
      if (!wanted.has(e.allowanceId)) await tx.shiftAllowance.delete({ where: { id: e.id } });
    }
    for (const [allowanceId, v] of wanted) {
      const prev = existingById.get(allowanceId);
      if (prev) {
        if (prev.amount !== v.amount || prev.clientAmount !== v.clientAmount) {
          await tx.shiftAllowance.update({ where: { id: prev.id }, data: { amount: v.amount, clientAmount: v.clientAmount } });
        }
      } else {
        await tx.shiftAllowance.create({
          data: { shiftId: shift.id, allowanceId, amount: v.amount, clientAmount: v.clientAmount, createdByUserId: params.actorUserId },
        });
      }
    }
  });
}

// 勤務先を変えてシフトを作り直した時に、付いている手当を新しいシフトに移す（付けた時の金額のまま）。
// 新しい勤務先では使わない手当（勤務先を絞ったもの）は移さない
export async function moveShiftAllowances(
  tx: Prisma.TransactionClient,
  params: { fromShiftId: string; toShiftId: string; companyRelationshipId: string | null },
) {
  const rows = await tx.shiftAllowance.findMany({
    where: { shiftId: params.fromShiftId },
    include: { allowance: { select: { workplaceKeys: true } } },
  });
  const ids = rows
    .filter((r) => allowanceAppliesTo({ workplaceKeys: stringIds(r.allowance.workplaceKeys) }, params))
    .map((r) => r.id);
  if (ids.length > 0) await tx.shiftAllowance.updateMany({ where: { id: { in: ids } }, data: { shiftId: params.toShiftId } });
}

// 業務内容をまとめる時に、まとめた勤務へ手当を付ける（もう付いている勤務はそのまま）
export async function addAllowanceToShifts(params: { companyId: string; shiftIds: string[]; allowanceId: string; actorUserId: string }) {
  const a = await prisma.allowance.findFirstOrThrow({ where: { id: params.allowanceId, companyId: params.companyId } });
  if (a.usage !== "SHIFT" || a.amountType !== "FIXED" || !a.staffAmount) throw new AllowanceError("決まった金額の手当を選んでください");
  const existing = new Set(
    (await prisma.shiftAllowance.findMany({ where: { shiftId: { in: params.shiftIds }, allowanceId: a.id }, select: { shiftId: true } })).map(
      (r) => r.shiftId,
    ),
  );
  const targets = params.shiftIds.filter((id) => !existing.has(id));
  if (targets.length === 0) return 0;
  await prisma.shiftAllowance.createMany({
    data: targets.map((shiftId) => ({
      shiftId,
      allowanceId: a.id,
      amount: a.staffAmount!,
      clientAmount: a.billToClient ? (a.clientAmount ?? a.staffAmount!) : null,
      createdByUserId: params.actorUserId,
    })),
  });
  return targets.length;
}

// スタッフの業務報告の画面用：会社ごとのスタッフが選べる手当（このスタッフに使えるもの）と、勤務ごとに付いている手当。
// 勤務先で使えるかは、勤務ごと（optionsFor）に見る
export type StaffAllowanceOption = {
  id: string;
  name: string;
  amountType: "FIXED" | "VARIABLE";
  staffAmount: number | null;
  isDeduction: boolean;
  workplaceKeys: string[];
};

export async function staffAllowanceContext(companyIds: string[], shiftIds: string[], staffUserId: string) {
  const [options, byShift] = await Promise.all([
    prisma.allowance.findMany({
      where: { companyId: { in: companyIds }, archivedAt: null, staffCanReport: true, usage: "SHIFT" },
      orderBy: { createdAt: "asc" },
    }),
    listShiftAllowances(shiftIds),
  ]);
  const optionsByCompany = new Map<string, StaffAllowanceOption[]>();
  for (const o of options) {
    const scope = { workplaceKeys: stringIds(o.workplaceKeys), staffUserIds: stringIds(o.staffUserIds) };
    if (scope.staffUserIds.length > 0 && !scope.staffUserIds.includes(staffUserId)) continue;
    optionsByCompany.set(o.companyId, [
      ...(optionsByCompany.get(o.companyId) ?? []),
      {
        id: o.id,
        name: o.name,
        amountType: o.amountType === "VARIABLE" ? "VARIABLE" : "FIXED",
        staffAmount: o.staffAmount,
        isDeduction: o.isDeduction,
        workplaceKeys: scope.workplaceKeys,
      },
    ]);
  }
  // その勤務（会社・勤務先）で選べる手当
  const optionsFor = (companyId: string, companyRelationshipId: string | null) =>
    (optionsByCompany.get(companyId) ?? []).filter((o) => allowanceAppliesTo(o, { companyRelationshipId }));
  return { optionsByCompany, optionsFor, byShift };
}

// 業務委託スタッフの請求書の「その他の項目」で選べる、会社が決めた項目（このスタッフに使えるもの）
export type InvoiceItemOption = {
  id: string;
  name: string;
  // 決まった単価（null＝スタッフが金額を入れる）
  unitPrice: number | null;
  // 請求から引くもの（家賃控除など）
  isDeduction: boolean;
};

export async function listInvoiceItemOptions(companyId: string, staffUserId: string, opts: { includeArchived?: boolean } = {}) {
  const rows = await prisma.allowance.findMany({
    where: { companyId, usage: "INVOICE", ...(opts.includeArchived ? {} : { archivedAt: null }) },
    orderBy: { createdAt: "asc" },
  });
  return rows
    .filter((a) => {
      const staff = stringIds(a.staffUserIds);
      return staff.length === 0 || staff.includes(staffUserId);
    })
    .map(
      (a): InvoiceItemOption & { archived: boolean } => ({
        id: a.id,
        name: a.name,
        unitPrice: a.amountType === "FIXED" ? a.staffAmount : null,
        isDeduction: a.isDeduction,
        archived: a.archivedAt !== null,
      }),
    );
}
