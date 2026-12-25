import { prisma } from "@/lib/prisma";

// 振込一覧：その月に振り込む人（発行済みの給料明細・承認済みの業務委託の請求書）を1行ずつ並べる。
// 振込先は、初めて振り込む人と、前回の支払いから変わった人だけ出す。

export type TransferBank = {
  bankName: string | null;
  branchName: string | null;
  accountType: string | null;
  accountNumber: string | null;
  accountHolderName: string | null;
};

export type TransferRow = {
  staffUserId: string;
  name: string;
  kind: "SALARY" | "INVOICE";
  amount: number;
  paymentDay: string | null;
  // 初めての振込・振込先が変わった時だけ
  bankNote: { reason: "FIRST" | "CHANGED"; bank: TransferBank } | null;
};

export type TransferGroup = {
  // チーム名（チームを使っていない会社・どのチームにも入っていない人は null）
  teamName: string | null;
  rows: TransferRow[];
  total: number;
};

export type TransferList = {
  rows: TransferRow[];
  // チームごとに分けた行（チームを使っていない会社は1つだけ）
  groups: TransferGroup[];
  total: number;
  // まだ発行していない明細・承認していない請求書がある人
  pendingNames: string[];
};

type PaymentRecord = { staffUserId: string; targetMonth: string; order: number; bank: TransferBank | null };

const bankKey = (b: TransferBank) =>
  [b.bankName, b.branchName, b.accountType, b.accountNumber, b.accountHolderName].map((v) => (v ?? "").replace(/\s/g, "")).join("|");
const hasBank = (b: TransferBank | null): b is TransferBank => Boolean(b && (b.bankName || b.accountNumber));

function bankOfSnapshot(snapshot: unknown): TransferBank | null {
  const bank = (snapshot as { bank?: TransferBank } | null)?.bank;
  return bank ?? null;
}

export async function buildTransferList(params: {
  companyId: string;
  targetMonth: string;
  staffUserIds: Set<string>;
  // 載せるチーム（複数のチームに入っている人は、チーム一覧で上にあるチームの1か所だけ）。order が小さいほど上
  teamOf?: Map<string, { name: string; order: number }>;
}): Promise<TransferList> {
  const { companyId, targetMonth, staffUserIds, teamOf } = params;
  const ids = [...staffUserIds];
  const [slips, invoices, memberships] = await Promise.all([
    prisma.salarySlip.findMany({
      where: { companyId, staffUserId: { in: ids }, targetMonth: { lte: targetMonth } },
      select: { id: true, staffUserId: true, targetMonth: true, sequence: true, status: true, staff: { select: { name: true } }, issues: { select: { snapshot: true, issuedAt: true } } },
    }),
    prisma.staffInvoice.findMany({
      where: { companyId, staffUserId: { in: ids }, targetMonth: { lte: targetMonth }, status: { in: ["APPROVED", "SUBMITTED", "RETURNED"] } },
      select: {
        id: true,
        staffUserId: true,
        targetMonth: true,
        sequence: true,
        status: true,
        total: true,
        submittedAt: true,
        bankName: true,
        branchName: true,
        accountType: true,
        accountNumber: true,
        accountHolderName: true,
        staff: { select: { name: true } },
      },
    }),
    prisma.companyMembership.findMany({
      where: { companyId, userId: { in: ids } },
      select: { userId: true, bankName: true, branchName: true, accountType: true, accountNumber: true, accountHolderName: true },
    }),
  ]);
  const currentBankByUser = new Map(memberships.map((m) => [m.userId, m as TransferBank]));

  // 支払いの記録（前回の振込先と比べるため）：発行済みの給料明細と承認済みの請求書
  const records: PaymentRecord[] = [];
  for (const s of slips) {
    if (s.status !== "ISSUED" || s.issues.length === 0) continue;
    const latest = s.issues.reduce((a, b) => (b.issuedAt > a.issuedAt ? b : a));
    records.push({ staffUserId: s.staffUserId, targetMonth: s.targetMonth, order: s.sequence, bank: bankOfSnapshot(latest.snapshot) });
  }
  for (const inv of invoices) {
    if (inv.status !== "APPROVED") continue;
    records.push({ staffUserId: inv.staffUserId, targetMonth: inv.targetMonth, order: inv.sequence, bank: inv as TransferBank });
  }
  // この支払いより前の、いちばん新しい支払い
  const previousOf = (staffUserId: string, order: number) =>
    records
      .filter((r) => r.staffUserId === staffUserId && (r.targetMonth < targetMonth || (r.targetMonth === targetMonth && r.order < order)))
      .sort((a, b) => (a.targetMonth === b.targetMonth ? a.order - b.order : a.targetMonth < b.targetMonth ? -1 : 1))
      .at(-1);
  const noteFor = (staffUserId: string, order: number, bank: TransferBank | null): TransferRow["bankNote"] => {
    const prev = previousOf(staffUserId, order);
    if (!prev) {
      const first = hasBank(bank) ? bank : (currentBankByUser.get(staffUserId) ?? null);
      return { reason: "FIRST", bank: first ?? { bankName: null, branchName: null, accountType: null, accountNumber: null, accountHolderName: null } };
    }
    // 前回の振込先が分からない（この機能より前に発行した明細）時は、比べられないので出さない
    if (!hasBank(prev.bank) || !hasBank(bank)) return null;
    return bankKey(prev.bank) !== bankKey(bank) ? { reason: "CHANGED", bank } : null;
  };

  const rows: TransferRow[] = [];
  const pending = new Set<string>();
  for (const s of slips) {
    if (s.targetMonth !== targetMonth) continue;
    // スタッフが請求書として発行した支払明細は、下の請求書の行に出る
    if (s.status === "INVOICED") continue;
    if (s.status !== "ISSUED" || s.issues.length === 0) {
      pending.add(s.staff.name);
      continue;
    }
    const latest = s.issues.reduce((a, b) => (b.issuedAt > a.issuedAt ? b : a));
    const snap = latest.snapshot as { net?: number; paymentDay?: string | null };
    rows.push({
      staffUserId: s.staffUserId,
      // 名前は発行した時ではなく今の名前（画面の一覧と見比べやすいように）
      name: `${s.staff.name}${s.sequence > 1 ? `（${s.sequence}枚目）` : ""}`,
      kind: "SALARY",
      amount: snap.net ?? 0,
      paymentDay: snap.paymentDay ?? null,
      bankNote: noteFor(s.staffUserId, s.sequence, bankOfSnapshot(latest.snapshot)),
    });
  }
  for (const inv of invoices) {
    if (inv.targetMonth !== targetMonth) continue;
    if (inv.status !== "APPROVED") {
      pending.add(inv.staff.name);
      continue;
    }
    rows.push({
      staffUserId: inv.staffUserId,
      name: `${inv.staff.name}${inv.sequence > 1 ? `（${inv.sequence}枚目）` : ""}`,
      kind: "INVOICE",
      amount: inv.total,
      paymentDay: null,
      bankNote: noteFor(inv.staffUserId, inv.sequence, inv as TransferBank),
    });
  }
  // 支払日ごと、その中は名前順
  rows.sort((a, b) => (a.paymentDay ?? "9999") .localeCompare(b.paymentDay ?? "9999") || a.name.localeCompare(b.name, "ja"));
  // チームごとに分ける（チームの並び順、どのチームにも入っていない人は最後）
  const groupMap = new Map<string, TransferGroup & { order: number }>();
  for (const r of rows) {
    const team = teamOf?.get(r.staffUserId) ?? null;
    const key = team ? `t:${team.name}:${team.order}` : "none";
    if (!groupMap.has(key)) groupMap.set(key, { teamName: team?.name ?? null, order: team?.order ?? Number.MAX_SAFE_INTEGER, rows: [], total: 0 });
    const g = groupMap.get(key)!;
    g.rows.push(r);
    g.total += r.amount;
  }
  const groups = [...groupMap.values()].sort((a, b) => a.order - b.order).map(({ teamName, rows, total }) => ({ teamName, rows, total }));
  return {
    rows,
    groups,
    total: rows.reduce((sum, r) => sum + r.amount, 0),
    pendingNames: [...pending].sort((a, b) => a.localeCompare(b, "ja")),
  };
}
