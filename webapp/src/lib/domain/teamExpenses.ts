import "server-only";
import { prisma } from "@/lib/prisma";
import type { ActiveMembership } from "@/lib/auth/session";
import { canManage, isCompanyScopeAdmin } from "@/lib/auth/permissions";
import { deleteNoteAttachmentFiles, claimNoteAttachments } from "@/lib/domain/noteAttachments";
import type { NoteAttachmentInput } from "@/lib/noteAttachments";

// 収支の「その他の経費」（手で入れる経費）。本部の管理者・編集者はどのチームにも本部（チームなし）にも、
// マネージャーは自分のチームの分だけ入れられる・直せる・消せる。

export type TeamExpenseInput = {
  date: string; // YYYY-MM-DD
  name: string;
  amount: number;
  teamId: string | null;
  memo?: string;
  attachments?: NoteAttachmentInput[];
};

function canEditExpenseOf(membership: ActiveMembership, teamId: string | null) {
  return teamId ? canManage(membership, teamId) : isCompanyScopeAdmin(membership);
}

async function normalize(membership: ActiveMembership, input: TeamExpenseInput) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || Number.isNaN(Date.parse(`${input.date}T00:00:00Z`))) throw new Error("invalid_date");
  const name = input.name.trim().slice(0, 100);
  if (!name) throw new Error("empty_name");
  const amount = Math.round(Number(input.amount));
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100_000_000) throw new Error("invalid_amount");
  const teamId = input.teamId || null;
  if (teamId) {
    const team = await prisma.team.findFirst({ where: { id: teamId, companyId: membership.companyId }, select: { id: true } });
    if (!team) throw new Error("invalid_team");
  }
  if (!canEditExpenseOf(membership, teamId)) throw new Error("forbidden");
  const memo = input.memo?.trim().slice(0, 1000) || null;
  return { date: new Date(`${input.date}T00:00:00Z`), name, amount, teamId, memo };
}

async function findEditable(membership: ActiveMembership, id: string) {
  const expense = await prisma.teamExpense.findFirst({
    where: { id, companyId: membership.companyId },
    include: { attachments: { select: { id: true, url: true } } },
  });
  if (!expense) throw new Error("not_found");
  if (!canEditExpenseOf(membership, expense.teamId)) throw new Error("forbidden");
  return expense;
}

export async function createTeamExpense(membership: ActiveMembership, userId: string, input: TeamExpenseInput) {
  const data = await normalize(membership, input);
  const attachments = await claimNoteAttachments(input.attachments, { userId, companyId: membership.companyId });
  return prisma.teamExpense.create({
    data: { ...data, companyId: membership.companyId, createdByUserId: userId, attachments: { create: attachments } },
  });
}

// 写真は、残すもの（keepAttachmentIds）と新しく足すもの（attachments）で置きかえる
export async function updateTeamExpense(
  membership: ActiveMembership,
  userId: string,
  id: string,
  input: TeamExpenseInput & { keepAttachmentIds: string[] },
) {
  const expense = await findEditable(membership, id);
  const data = await normalize(membership, input);
  const keep = new Set(input.keepAttachmentIds);
  const removed = expense.attachments.filter((a) => !keep.has(a.id));
  if (expense.attachments.length - removed.length + (input.attachments?.length ?? 0) > 5) throw new Error("too_many_attachments");
  const attachments = await claimNoteAttachments(input.attachments, { userId, companyId: membership.companyId });
  await prisma.$transaction([
    prisma.noteAttachment.deleteMany({ where: { id: { in: removed.map((a) => a.id) } } }),
    prisma.teamExpense.update({ where: { id }, data: { ...data, attachments: { create: attachments } } }),
  ]);
  await deleteNoteAttachmentFiles(removed.map((a) => a.url));
}

export async function deleteTeamExpense(membership: ActiveMembership, id: string) {
  const expense = await findEditable(membership, id);
  await prisma.teamExpense.delete({ where: { id } });
  await deleteNoteAttachmentFiles(expense.attachments.map((a) => a.url));
}

// 経費の「よく使う項目」（チームごと。teamIdがnullなら本部）。そのチームの経費を入れられる人が足す・外す
export async function listExpensePresets(companyId: string) {
  return prisma.expensePreset.findMany({
    where: { companyId },
    orderBy: { createdAt: "asc" },
    select: { id: true, teamId: true, name: true, amount: true },
  });
}

export async function addExpensePreset(membership: ActiveMembership, input: { teamId: string | null; name: string; amount: number }) {
  const companyId = membership.companyId;
  const teamId = input.teamId || null;
  if (teamId && !(await prisma.team.findFirst({ where: { id: teamId, companyId }, select: { id: true } }))) throw new Error("invalid_team");
  if (!canEditExpenseOf(membership, teamId)) throw new Error("forbidden");
  const name = input.name.trim().slice(0, 100);
  const amount = Math.round(Number(input.amount));
  if (!name) throw new Error("empty_name");
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100_000_000) throw new Error("invalid_amount");
  if ((await prisma.expensePreset.count({ where: { companyId, teamId } })) >= 30) throw new Error("too_many_presets");
  const same = await prisma.expensePreset.findFirst({ where: { companyId, teamId, name, amount }, select: { id: true } });
  if (same) return same;
  return prisma.expensePreset.create({ data: { companyId, teamId, name, amount }, select: { id: true } });
}

export async function deleteExpensePreset(membership: ActiveMembership, id: string) {
  const preset = await prisma.expensePreset.findFirst({ where: { id, companyId: membership.companyId } });
  if (!preset) return;
  if (!canEditExpenseOf(membership, preset.teamId)) throw new Error("forbidden");
  await prisma.expensePreset.delete({ where: { id } });
}
