import "server-only";
import { prisma } from "@/lib/prisma";
import { computeApprovedWorkLines, payrollPeriod, staffInvoicedLineShiftIds, type ComputedWorkLine } from "@/lib/domain/payroll";
import { hasRemainingPdfQuota } from "@/lib/domain/plans";
import { postLedgerEntry } from "@/lib/domain/wallet";
import { monthContaining } from "@/lib/closingPeriod";
import { describeStaffInvoiceChanges, staffInvoiceSnapshot } from "@/lib/staffInvoiceChanges";
import { computeStaffInvoiceTotals, sanitizeExpenses, isValidTargetMonth, type StaffInvoiceExpense } from "@/lib/staffInvoiceTotals";
import { listInvoiceItemOptions } from "@/lib/domain/allowances";

export { computeStaffInvoiceTotals, sanitizeExpenses, isValidTargetMonth, type StaffInvoiceExpense };

// 業務委託のスタッフから会社へ出す請求書。
// ・業務の行は承認済みの業務報告から自動で作る（給与明細と同じ単価）。スタッフは金額を直せず、
//   足せるのは「その他の項目」（交通費など）の行と備考だけ。
// ・源泉徴収するか・消費税を上乗せするかは、会社がスタッフごとに決める（CompanyMembership）。
// ・会社は最初に開いた時に1件分（プランの無料枠、無ければ1Tee）使う。同じスタッフの同じ月は
//   1回だけ（直して再提出されても無料）。その月の支払明細をもう発行していれば無料。


// 請求書を出せるのは「その会社との今の契約が業務委託」の人だけ。
// ・同意済みで有効（ACTIVE）な契約があれば、その中で一番新しい契約の雇用形態で決める
//   （昔の業務委託の契約が残っていても、今がアルバイトなら出せない）
// ・有効な契約が無い（終わった）場合は、一番新しい契約が業務委託で、終わってから2か月以内のときだけ
//   出せる（最後の月の分を、月が明けてから出せるように）
const ENDED_GRACE_DAYS = 62;
type ContractRow = {
  status: string;
  createdAt: Date;
  updatedAt: Date;
  contractEndDate: Date | null;
  template: { companyId: string; employmentType: string; contractEndDate: Date | null; company: { id: string; name: string } };
};
function isCurrentlyContractor(contracts: ContractRow[], now = new Date()) {
  const active = contracts.filter((c) => c.status === "ACTIVE").sort((x, y) => y.createdAt.getTime() - x.createdAt.getTime());
  if (active.length > 0) return active[0].template.employmentType === "CONTRACTOR";
  const ended = contracts.filter((c) => c.status === "ENDED").sort((x, y) => y.createdAt.getTime() - x.createdAt.getTime());
  const latest = ended[0];
  if (!latest || latest.template.employmentType !== "CONTRACTOR") return false;
  const endedAt = latest.contractEndDate ?? latest.template.contractEndDate ?? latest.updatedAt;
  return now.getTime() - endedAt.getTime() <= ENDED_GRACE_DAYS * 24 * 3600e3;
}

async function contractsOf(staffUserId: string, companyId?: string) {
  return prisma.staffContract.findMany({
    where: { staffUserId, status: { not: "PENDING_CONSENT" }, ...(companyId ? { template: { companyId } } : {}) },
    select: {
      status: true,
      createdAt: true,
      updatedAt: true,
      contractEndDate: true,
      template: { select: { companyId: true, employmentType: true, contractEndDate: true, company: { select: { id: true, name: true } } } },
    },
  });
}

export async function isContractorOf(staffUserId: string, companyId: string) {
  return isCurrentlyContractor(await contractsOf(staffUserId, companyId));
}

// 会社側：この中に今の契約が業務委託のスタッフが1人でもいるか（給料明細の一覧に「届いた請求書」の欄を出すかどうか）
export async function hasContractorStaff(companyId: string, staffUserIds: string[]) {
  return (await listContractorStaffIds(companyId, staffUserIds)).size > 0;
}

// 今の契約が業務委託のスタッフ（会社が請求書を作る相手）
export async function listContractorStaffIds(companyId: string, staffUserIds: string[]) {
  if (staffUserIds.length === 0) return new Set<string>();
  const contracts = await prisma.staffContract.findMany({
    where: { staffUserId: { in: staffUserIds }, status: { not: "PENDING_CONSENT" }, template: { companyId } },
    select: {
      staffUserId: true,
      status: true,
      createdAt: true,
      updatedAt: true,
      contractEndDate: true,
      template: { select: { companyId: true, employmentType: true, contractEndDate: true, company: { select: { id: true, name: true } } } },
    },
  });
  const byStaff = new Map<string, ContractRow[]>();
  for (const c of contracts) byStaff.set(c.staffUserId, [...(byStaff.get(c.staffUserId) ?? []), c]);
  return new Set([...byStaff.entries()].filter(([, rows]) => isCurrentlyContractor(rows)).map(([id]) => id));
}

// スタッフが請求書を出せる会社（今の契約が業務委託の、所属している会社）
export async function listContractorCompanies(staffUserId: string) {
  const [contracts, memberships] = await Promise.all([
    contractsOf(staffUserId),
    prisma.companyMembership.findMany({ where: { userId: staffUserId }, select: { companyId: true } }),
  ]);
  const memberOf = new Set(memberships.map((m) => m.companyId));
  const byCompany = new Map<string, ContractRow[]>();
  for (const c of contracts) {
    if (!memberOf.has(c.template.companyId)) continue;
    byCompany.set(c.template.companyId, [...(byCompany.get(c.template.companyId) ?? []), c]);
  }
  return [...byCompany.values()].filter((rows) => isCurrentlyContractor(rows)).map((rows) => rows[0].template.company);
}

async function countPendingReports(companyId: string, staffUserId: string, targetMonth: string) {
  // 対象期間は会社の給料の締め日と同じ
  const { start, end } = await payrollPeriod(companyId, targetMonth);
  return prisma.workReport.count({
    where: {
      staffUserId,
      outcome: "WORKED",
      approvalStatus: { not: "APPROVED" },
      shift: { companyId, date: { gte: start, lt: end } },
    },
  });
}

// 一度請求に使った勤務は、二度と請求書に入れない（週払いで何枚出しても、前の月の分を後から付けても二重にならない）。
// 「使った」は、提出済み・承認済みの請求書に入っていること（差し戻されたら外れて、出し直しに使える）。
async function usedShiftIds(companyId: string, staffUserId: string, excludeInvoiceId: string | null) {
  return staffInvoicedLineShiftIds(companyId, staffUserId, excludeInvoiceId);
}

// 前の月以前の未請求の分は、どこまでさかのぼって入れるか
const UNBILLED_LOOKBACK_DAYS = 400;
const DAY_MS = 24 * 3600e3;
function mdLabel(d: Date) {
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

// 請求書の勤務の行：対象月の締め日（「◯日まで」にしていればその日）までの承認済みの勤務のうち、まだ請求していないもの。
// 前の月以前に請求し忘れた分も入る（明細には日付が出る）。
async function computeStaffInvoiceWorkLines(params: {
  companyId: string;
  staffUserId: string;
  targetMonth: string;
  periodEnd: Date | null;
  excludeInvoiceId: string | null;
  // ✅を外した勤務（この請求書には入れない）
  uncheckedShiftIds?: Set<string>;
  // 新しく作る請求書：その月の勤務があれば、前の月以前の分は最初は✅なしにする（入れるかはスタッフが選ぶ）
  uncheckEarlierByDefault?: boolean;
}) {
  const period = await payrollPeriod(params.companyId, params.targetMonth);
  const lastDay = new Date(period.end.getTime() - DAY_MS);
  // 「◯日まで」の欄は無くした（✅で選ぶ）。前に保存した日付があっても、勤務は締め日まで全部出す
  const end = period.end;
  const start = new Date(end.getTime() - UNBILLED_LOOKBACK_DAYS * DAY_MS);
  const used = await usedShiftIds(params.companyId, params.staffUserId, params.excludeInvoiceId);
  const { lines: allLines } = await computeApprovedWorkLines({
    companyId: params.companyId,
    staffUserId: params.staffUserId,
    targetMonth: params.targetMonth,
    range: { start, end },
    excludedShiftIds: used.work,
    // 会社がキャンセル補償の額を決めて「明細に入れる」にした分も、請求書に入れる（請求書を出す人への支払いを1枚にまとめる）
    includeCancelPay: true,
    excludedCancelPayShiftIds: used.cancelPay,
  });
  allLines.sort((a, b) => a.description.localeCompare(b.description));
  const lineDay = (l: { description: string }) => new Date(`${l.description.slice(0, 10)}T00:00:00.000Z`);
  const unchecked = new Set(params.uncheckedShiftIds ?? []);
  if (params.uncheckEarlierByDefault && allLines.some((l) => lineDay(l) >= period.start)) {
    for (const l of allLines) if (lineDay(l) < period.start) unchecked.add(l.shiftId);
  }
  const lines = allLines.filter((l) => !unchecked.has(l.shiftId));
  const firstDate = lines.length > 0 ? new Date(`${lines[0].description.slice(0, 10)}T00:00:00.000Z`) : null;
  const includesEarlier = Boolean(firstDate && firstDate < period.start);
  // ✅を外した勤務がある時は、対象期間を「✅を付けた最後の勤務の日まで」にする（全部✅なら締め日まで）
  const checkedDates = lines.map((l) => l.description.slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
  const lastChecked = checkedDates.length ? new Date(`${checkedDates.reduce((a, b) => (a > b ? a : b))}T00:00:00.000Z`) : null;
  const until =
    lines.length < allLines.length && lastChecked && lastChecked >= period.start && lastChecked < lastDay ? lastChecked : null;
  // 対象期間の表示：前の月以前の分が入っている・✅を外して途中までにした時は、実際の期間を出す
  const rangeLabel =
    includesEarlier || until
      ? `${mdLabel(includesEarlier ? firstDate! : period.start)}〜${mdLabel(until ?? lastDay)}${includesEarlier ? "（前月以前の分を含む）" : ""}`
      : period.rangeLabel;
  // 入っている勤務が全部前の月以前なら、その月の分として出すのが自然（その月を返す。そうでなければnull）
  const lineDates = lines.map((l) => l.description.slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
  const lastDate = lineDates.length ? lineDates.reduce((a, b) => (a > b ? a : b)) : null;
  const suggestedMonth =
    lastDate && new Date(`${lastDate}T00:00:00.000Z`) < period.start ? monthContaining(lastDate, period.closingDay) : null;
  return {
    lines,
    allLines,
    rangeLabel,
    suggestedMonth,
    includesEarlier,
    earlierCount: allLines.filter((l) => !l.kind && new Date(`${l.description.slice(0, 10)}T00:00:00.000Z`) < period.start).length,
    until,
    unchecked,
    periodStart: period.start.toISOString().slice(0, 10),
  };
}

function parseUntil(value: string | null | undefined) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

// スタッフの画面に出す請求書（まだ作っていなければ、保存せずに下書きの中身だけを返す）。
// 下書き・差し戻し中は業務の行を毎回作り直し、提出後・承認後は提出した時点の行のまま。
export async function getStaffInvoiceForStaff(
  staffUserId: string,
  companyId: string,
  targetMonth: string,
  sequence = 1,
  untilParam: string | null = null,
  // COMPANY＝会社が作る画面（下書きを直せる）／STAFF＝スタッフの画面（確認を依頼された請求書の名前・住所・登録番号だけ直せる）
  viewer: "STAFF" | "COMPANY" = "STAFF",
) {
  const [membership, user, existing, latestContract, previous] = await Promise.all([
    prisma.companyMembership.findUniqueOrThrow({ where: { userId_companyId: { userId: staffUserId, companyId } } }),
    prisma.user.findUniqueOrThrow({ where: { id: staffUserId } }),
    prisma.staffInvoice.findUnique({
      where: { companyId_staffUserId_targetMonth_sequence: { companyId, staffUserId, targetMonth, sequence } },
    }),
    prisma.staffContract.findFirst({
      where: { staffUserId, status: { not: "PENDING_CONSENT" }, template: { companyId } },
      orderBy: { createdAt: "desc" },
      select: { partyName: true, partyAddress: true },
    }),
    prisma.staffInvoice.findFirst({
      where: { companyId, staffUserId, targetMonth: { lt: targetMonth } },
      orderBy: { targetMonth: "desc" },
      select: { issuerName: true, issuerAddress: true },
    }),
  ]);

  // 勤務の行・その他の項目を直せるか：会社は下書き、スタッフは（前の仕組みで出して）差し戻された請求書
  const editable =
    viewer === "COMPANY" ? !existing || existing.status === "DRAFT" : existing?.status === "RETURNED";
  // 請求する人（名前・住所・登録番号）を直せるか：スタッフだけ
  const issuerEditable = viewer === "STAFF" && (existing?.status === "REQUESTED" || existing?.status === "RETURNED");
  // 「◯日まで」：画面で選び直した日 → 保存してある日 → なし（締め日まで）
  const periodEnd = untilParam !== null ? parseUntil(untilParam) : (existing?.periodEnd ?? null);
  const unchecked = new Set((existing?.excludedShiftIds as string[] | undefined) ?? []);
  const computed = editable
    ? await computeStaffInvoiceWorkLines({
        companyId,
        staffUserId,
        targetMonth,
        periodEnd,
        excludeInvoiceId: existing?.id ?? null,
        uncheckedShiftIds: unchecked,
        uncheckEarlierByDefault: !existing,
      })
    : null;
  // 下書き・差し戻し中は、✅を外したものも含めて全部の候補を出す（外したものは画面で✅なし）
  const workLines: ComputedWorkLine[] = computed ? computed.allLines : (existing!.workLines as ComputedWorkLine[]);
  const uncheckedShiftIds = computed ? computed.allLines.filter((l) => computed.unchecked.has(l.shiftId)).map((l) => l.shiftId) : [];
  // 提出した後に、まだ請求していない勤務が残っていれば「次の請求書を作る」を出す（週払いなど）
  const remainingAfterSubmit =
    viewer === "COMPANY" && existing && existing.status !== "DRAFT"
      ? (await computeStaffInvoiceWorkLines({ companyId, staffUserId, targetMonth, periodEnd: null, excludeInvoiceId: null })).lines.length
      : 0;
  const expenses = sanitizeExpenses(existing?.expenses ?? []);
  const withholding = editable ? membership.contractorWithholding : existing!.withholding;
  const taxExclusive = editable ? membership.contractorTaxExclusive : existing!.taxExclusive;
  const totals = editable
    ? computeStaffInvoiceTotals({ workLines: computed!.lines, expenses, withholding, taxExclusive })
    : {
        workSubtotal: existing!.workSubtotal,
        taxAmount: existing!.taxAmount,
        withholdingAmount: existing!.withholdingAmount,
        expensesTotal: existing!.expensesTotal,
        total: existing!.total,
      };

  return {
    id: existing?.id ?? null,
    status: existing?.status ?? "DRAFT",
    editable,
    issuerEditable,
    workLines,
    expenses,
    note: existing?.note ?? "",
    issuerName: existing?.issuerName ?? previous?.issuerName ?? latestContract?.partyName ?? user.name,
    issuerAddress: existing?.issuerAddress ?? previous?.issuerAddress ?? latestContract?.partyAddress ?? user.address ?? "",
    registrationNumber: existing?.registrationNumber ?? user.invoiceRegistrationNumber ?? "",
    bank: editable || issuerEditable
      ? {
          bankName: membership.bankName,
          branchName: membership.branchName,
          accountType: membership.accountType,
          accountNumber: membership.accountNumber,
          accountHolderName: membership.accountHolderName,
        }
      : {
          bankName: existing!.bankName,
          branchName: existing!.branchName,
          accountType: existing!.accountType,
          accountNumber: existing!.accountNumber,
          accountHolderName: existing!.accountHolderName,
        },
    withholding,
    taxExclusive,
    ...totals,
    pendingReportCount: editable ? await countPendingReports(companyId, staffUserId, targetMonth) : 0,
    // 対象期間（締め日が末日でない会社・前月以前の分を含む・◯日まで の時）。提出後は提出した時点のまま
    periodRangeLabel: editable ? computed!.rangeLabel : existing!.periodRangeLabel,
    sequence,
    periodEnd: computed?.until ? computed.until.toISOString().slice(0, 10) : (existing?.periodEnd?.toISOString().slice(0, 10) ?? null),
    earlierCount: computed?.earlierCount ?? 0,
    // この月の最初の日（これより前の勤務は「前の月以前の分」として分けて出す）
    periodStart: computed?.periodStart ?? null,
    // 選んだ月の勤務が無く、前の月以前の分だけの時のその月（「◯月分にする」を出す）
    suggestedMonth: computed?.suggestedMonth ?? null,
    uncheckedShiftIds,
    remainingAfterSubmit,
    submittedAt: existing?.submittedAt?.toISOString() ?? null,
    reviewedAt: existing?.reviewedAt?.toISOString() ?? null,
    returnReason: existing?.returnReason ?? null,
  };
}

export type StaffInvoiceInput = {
  expenses: StaffInvoiceExpense[];
  // ✅を外した勤務（この請求書には入れず、未請求のまま次の請求書へ）
  uncheckedShiftIds?: string[];
  note: string;
  issuerName: string;
  issuerAddress: string;
  registrationNumber: string;
};

export class StaffInvoiceError extends Error {}

// 会社が決めた項目（設定＞手当の「業務委託の請求書で選ぶ」）の行は、名前・単価・足すか引くかを会社の設定にそろえる。
// しまった項目でも、もう入っている行はそのまま使える。使えない項目の印は外して、自由入力の行として残す
async function applyInvoiceItemOptions(companyId: string, staffUserId: string, expenses: StaffInvoiceExpense[]) {
  if (!expenses.some((e) => e.allowanceId)) return expenses;
  const options = new Map((await listInvoiceItemOptions(companyId, staffUserId, { includeArchived: true })).map((o) => [o.id, o]));
  return sanitizeExpenses(
    expenses.map((e) => {
      const o = e.allowanceId ? options.get(e.allowanceId) : undefined;
      if (!o) {
        const { allowanceId: _drop, ...rest } = e;
        void _drop;
        return rest;
      }
      const sign = o.isDeduction ? -1 : 1;
      const unitPrice = sign * Math.abs(o.unitPrice ?? e.unitPrice);
      return { label: o.name, quantity: e.quantity, unitPrice, allowanceId: o.id };
    }),
  );
}

// 下書きの保存（submit=trueなら提出まで）。提出した時点の業務の行・振込先・会社の設定（源泉・消費税）を写して固定する。
export async function saveStaffInvoice(params: {
  staffUserId: string;
  companyId: string;
  targetMonth: string;
  sequence?: number;
  periodEnd?: string | null;
  input: StaffInvoiceInput;
  submit: boolean;
}) {
  const { staffUserId, companyId, targetMonth } = params;
  const sequence = Number.isInteger(params.sequence) && params.sequence! >= 1 && params.sequence! <= 99 ? params.sequence! : 1;
  if (!isValidTargetMonth(targetMonth)) throw new StaffInvoiceError("対象月が正しくありません。");
  if (!(await isContractorOf(staffUserId, companyId))) throw new StaffInvoiceError("業務委託の契約がある会社にだけ請求書を出せます。");

  const existing = await prisma.staffInvoice.findUnique({
    where: { companyId_staffUserId_targetMonth_sequence: { companyId, staffUserId, targetMonth, sequence } },
  });
  if (existing && existing.status !== "DRAFT" && existing.status !== "RETURNED") {
    throw new StaffInvoiceError("提出済みの請求書は直せません。会社から差し戻されると直せるようになります。");
  }

  const membership = await prisma.companyMembership.findUniqueOrThrow({
    where: { userId_companyId: { userId: staffUserId, companyId } },
  });
  const expenses = await applyInvoiceItemOptions(companyId, staffUserId, sanitizeExpenses(params.input.expenses));
  const issuerName = params.input.issuerName.trim().slice(0, 100);
  const issuerAddress = params.input.issuerAddress.trim().slice(0, 200);
  const registrationNumber = params.input.registrationNumber.trim().toUpperCase().slice(0, 20);
  if (registrationNumber && !/^T\d{13}$/.test(registrationNumber)) {
    throw new StaffInvoiceError("登録番号は「T」と13桁の数字で入力してください（無い場合は空欄のまま）。");
  }
  const note = params.input.note.trim().slice(0, 500);

  const computed = await computeStaffInvoiceWorkLines({
    companyId,
    staffUserId,
    targetMonth,
    periodEnd: parseUntil(params.periodEnd ?? null),
    excludeInvoiceId: existing?.id ?? null,
    uncheckedShiftIds: new Set((params.input.uncheckedShiftIds ?? []).filter((id) => typeof id === "string").slice(0, 1000)),
  });
  const workLines = computed.lines;
  const uncheckedShiftIds = computed.allLines.filter((l) => !workLines.includes(l)).map((l) => l.shiftId);
  if (params.submit) {
    if (!issuerName) throw new StaffInvoiceError("名前を入力してください。");
    if (!issuerAddress) throw new StaffInvoiceError("住所を入力してください。");
    if (workLines.length === 0 && expenses.length === 0) {
      throw new StaffInvoiceError("まだ請求していない承認済みの勤務がありません。会社が業務報告を承認すると請求書に入ります。");
    }
  }
  const totals = computeStaffInvoiceTotals({
    workLines,
    expenses,
    withholding: membership.contractorWithholding,
    taxExclusive: membership.contractorTaxExclusive,
  });
  if (params.submit && totals.total < 0) {
    throw new StaffInvoiceError("請求金額がマイナスになっています。引く項目の金額を確かめてください。");
  }

  const data = {
    workLines,
    expenses,
    note: note || null,
    issuerName: issuerName || null,
    issuerAddress: issuerAddress || null,
    registrationNumber: registrationNumber || null,
    bankName: membership.bankName,
    branchName: membership.branchName,
    accountType: membership.accountType,
    accountNumber: membership.accountNumber,
    accountHolderName: membership.accountHolderName,
    withholding: membership.contractorWithholding,
    taxExclusive: membership.contractorTaxExclusive,
    showWorkplace: membership.contractorInvoiceShowWorkplace,
    ...totals,
    periodRangeLabel: computed.rangeLabel,
    periodEnd: computed.until,
    excludedShiftIds: uncheckedShiftIds,
    ...(params.submit ? { status: "SUBMITTED" as const, submittedAt: new Date(), returnReason: null } : {}),
  };

  // 差し戻された請求書を出し直す時は、差し戻した時点からの変更をやりとりに残す
  const resubmitBody =
    params.submit && existing?.status === "RETURNED"
      ? await (async () => {
          const lastReject = await prisma.staffInvoiceMessage.findFirst({
            where: { staffInvoiceId: existing.id, kind: "REJECT" },
            orderBy: { createdAt: "desc" },
            select: { snapshot: true },
          });
          const changes = describeStaffInvoiceChanges(lastReject?.snapshot ?? null, staffInvoiceSnapshot({ ...data, total: totals.total }));
          if (changes === null) return "直して出し直しました";
          return changes.length > 0 ? `直して出し直しました\n${changes.join("\n")}` : "内容は変えずに出し直しました";
        })()
      : null;

  const saved = await prisma.$transaction(async (tx) => {
    // 登録番号は本人の情報として覚えておき、次の請求書（他の会社宛ても）に自動で入れる
    await tx.user.update({ where: { id: staffUserId }, data: { invoiceRegistrationNumber: registrationNumber || null } });
    const row = existing
      ? await tx.staffInvoice.update({ where: { id: existing.id }, data })
      : await tx.staffInvoice.create({ data: { companyId, staffUserId, targetMonth, sequence, ...data } });
    if (resubmitBody) {
      await tx.staffInvoiceMessage.create({
        data: { staffInvoiceId: row.id, author: "STAFF", kind: "RESUBMIT", body: resubmitBody, userId: staffUserId },
      });
    }
    return row;
  });
  return { invoice: saved, wasResubmission: Boolean(params.submit && existing?.submittedAt) };
}

// 会社の画面の「業務委託のスタッフから届いた請求書」— 提出済み・差し戻し中・承認済み（下書きは出さない）
// スタッフが請求書を取り下げる（間違えて出した・別の1枚にまとめたい時）。承認前（確認待ち・差し戻し中）だけ。
// 会社がまだ開いていなければ、そのまま消す（会社には何も残らない）。開いた後なら「取り下げ」として残す
// （開いた時の課金の記録を消さないため）。どちらでも、入っていた勤務は未請求に戻り、次の請求書に入れられる。
export async function withdrawStaffInvoice(params: { staffUserId: string; invoiceId: string }) {
  const invoice = await prisma.staffInvoice.findUnique({ where: { id: params.invoiceId } });
  if (!invoice || invoice.staffUserId !== params.staffUserId) throw new StaffInvoiceError("請求書が見つかりません。");
  if (invoice.status !== "SUBMITTED" && invoice.status !== "RETURNED") {
    throw new StaffInvoiceError(invoice.status === "APPROVED" ? "承認済みの請求書は取り下げられません。会社に連絡してください。" : "この請求書は取り下げられません。");
  }
  if (!invoice.openedAt && !invoice.chargeSettledAt) {
    await prisma.staffInvoice.delete({ where: { id: invoice.id } });
    return { invoice, deleted: true as const };
  }
  await prisma.$transaction([
    prisma.staffInvoice.update({ where: { id: invoice.id }, data: { status: "WITHDRAWN" } }),
    prisma.staffInvoiceMessage.create({
      data: { staffInvoiceId: invoice.id, author: "STAFF", kind: "WITHDRAW", body: "スタッフが請求書を取り下げました", userId: params.staffUserId },
    }),
  ]);
  return { invoice, deleted: false as const };
}

export async function listReceivedStaffInvoices(companyId: string, targetMonth: string, staffUserIds: Set<string>) {
  const rows = await prisma.staffInvoice.findMany({
    where: { companyId, targetMonth, status: { not: "DRAFT" }, submittedAt: { not: null } },
    include: { staff: { select: { name: true } } },
    orderBy: { submittedAt: "asc" },
  });
  return rows.filter((r) => staffUserIds.has(r.staffUserId));
}

// 開く時に1件分使うかどうか（画面の確認メッセージ用）。すでにこの月の分を精算済み・支払明細を発行済みなら無料
export async function staffInvoiceOpenCost(invoice: { companyId: string; staffUserId: string; targetMonth: string; chargeSettledAt: Date | null }) {
  if (invoice.chargeSettledAt) return "free" as const;
  // 同じ人・同じ月の請求書は、何枚届いても1回分（週払いなど）
  const settledSameMonth = await prisma.staffInvoice.count({
    where: { companyId: invoice.companyId, staffUserId: invoice.staffUserId, targetMonth: invoice.targetMonth, chargeSettledAt: { not: null } },
  });
  if (settledSameMonth > 0) return "free" as const;
  const issued = await prisma.salarySlipIssue.count({
    where: { salarySlip: { companyId: invoice.companyId, staffUserId: invoice.staffUserId, targetMonth: invoice.targetMonth } },
  });
  return issued > 0 ? ("free" as const) : ("charge" as const);
}

// 会社が請求書を開く（最初の1回だけ課金）。Teeが足りなければ insufficient_tee_balance を投げる。
export async function openStaffInvoice(params: { invoiceId: string; companyId: string; userId: string }) {
  return prisma.$transaction(async (tx) => {
    const invoice = await tx.staffInvoice.findUniqueOrThrow({ where: { id: params.invoiceId } });
    if (invoice.companyId !== params.companyId || !invoice.submittedAt) throw new Error("forbidden");
    if (invoice.chargeSettledAt) {
      if (!invoice.openedAt) {
        await tx.staffInvoice.update({ where: { id: invoice.id }, data: { openedAt: new Date(), openedByUserId: params.userId } });
      }
      return { charged: "none" as const };
    }
    return { charged: await settleStaffInvoiceCharge(tx, invoice, params.userId) };
  });
}

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
// この請求書の1件分を精算する（同じ人・同じ月で精算済み・支払明細を発行済みなら無料。プランの無料枠 → 無ければ1Tee）
async function settleStaffInvoiceCharge(
  tx: Tx,
  invoice: { id: string; companyId: string; staffUserId: string; targetMonth: string; openedAt: Date | null; openedByUserId: string | null },
  userId: string,
) {
  const issued = await tx.salarySlipIssue.count({
    where: { salarySlip: { companyId: invoice.companyId, staffUserId: invoice.staffUserId, targetMonth: invoice.targetMonth } },
  });
  // 同じ人・同じ月の請求書は、何枚届いても1回分（週払いなど）
  const settledSameMonth = await tx.staffInvoice.count({
    where: {
      companyId: invoice.companyId,
      staffUserId: invoice.staffUserId,
      targetMonth: invoice.targetMonth,
      chargeSettledAt: { not: null },
      id: { not: invoice.id },
    },
  });
  let countsAgainstQuota = false;
  let chargedTee = false;
  if (issued === 0 && settledSameMonth === 0) {
    const company = await tx.company.findUniqueOrThrow({ where: { id: invoice.companyId }, select: { planTier: true } });
    countsAgainstQuota = await hasRemainingPdfQuota(tx, invoice.companyId, company.planTier, invoice.targetMonth);
    if (!countsAgainstQuota) {
      chargedTee = true;
      await postLedgerEntry(tx, {
        companyId: invoice.companyId,
        type: "CONSUME_STAFF_INVOICE_OPEN",
        amount: -1,
        createdByUserId: userId,
      });
    }
  }
  await tx.staffInvoice.update({
    where: { id: invoice.id },
    data: {
      openedAt: invoice.openedAt ?? new Date(),
      openedByUserId: invoice.openedByUserId ?? userId,
      chargeSettledAt: new Date(),
      countsAgainstQuota,
      chargedTee,
    },
  });
  return chargedTee ? ("tee" as const) : countsAgainstQuota ? ("quota" as const) : ("none" as const);
}

export async function reviewStaffInvoice(params: {
  invoiceId: string;
  companyId: string;
  userId: string;
  decision: "approve" | "return";
  reason?: string;
}) {
  const invoice = await prisma.staffInvoice.findUniqueOrThrow({ where: { id: params.invoiceId } });
  if (invoice.companyId !== params.companyId) throw new Error("forbidden");
  if (!invoice.chargeSettledAt) throw new StaffInvoiceError("先に請求書を開いて内容を確認してください。");
  if (invoice.status !== "SUBMITTED") throw new StaffInvoiceError("この請求書は確認待ちではありません。");
  const reason = (params.reason ?? "").trim().slice(0, 500);
  if (params.decision === "return" && !reason) throw new StaffInvoiceError("差し戻す理由を入力してください。");
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const updated = await tx.staffInvoice.update({
      where: { id: invoice.id },
      data: {
        status: params.decision === "approve" ? "APPROVED" : "RETURNED",
        reviewedAt: now,
        reviewedByUserId: params.userId,
        returnReason: params.decision === "return" ? reason : null,
      },
    });
    // 差し戻しはやりとりに残す（差し戻した時点の中身も残して、出し直した時に何を変えたかを出す）
    if (params.decision === "return") {
      await tx.staffInvoiceMessage.create({
        data: {
          staffInvoiceId: invoice.id,
          author: "COMPANY",
          kind: "REJECT",
          body: reason,
          userId: params.userId,
          snapshot: staffInvoiceSnapshot(invoice),
          createdAt: now,
        },
      });
    }
    return updated;
  });
}

// 請求書の差し戻しのやりとり（古い順）。会社が見る時は差し戻した人の名前、スタッフが見る時は会社名を出す
export async function listStaffInvoiceMessages(staffInvoiceId: string, viewer: "COMPANY" | "STAFF", companyName: string) {
  const messages = await prisma.staffInvoiceMessage.findMany({ where: { staffInvoiceId }, orderBy: { createdAt: "asc" } });
  const userIds = [...new Set(messages.map((m) => m.userId).filter((id): id is string => Boolean(id)))];
  const names = new Map(
    (userIds.length ? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : []).map((u) => [u.id, u.name]),
  );
  return messages.map((m) => {
    const jst = new Date(m.createdAt.getTime() + 9 * 3600e3);
    return {
      id: m.id,
      author: m.author as "COMPANY" | "STAFF",
      kind: m.kind,
      body: m.body,
      at: `${jst.getUTCMonth() + 1}/${jst.getUTCDate()} ${jst.toISOString().slice(11, 16)}`,
      by: m.author === "COMPANY" ? (viewer === "STAFF" ? companyName : (m.userId ? names.get(m.userId) : null) ?? null) : null,
    };
  });
}

// 会社が承認を取り消す（間違えて承認した時）。「確認待ち」に戻すだけで、スタッフには知らせない。
// 開いた時の課金は済んでいるのでもう一度はかからない。勤務は確認待ちでも請求済みのまま（二重請求・二重払いを防ぐ）
export async function unapproveStaffInvoice(params: { invoiceId: string; companyId: string }) {
  const invoice = await prisma.staffInvoice.findUniqueOrThrow({ where: { id: params.invoiceId } });
  if (invoice.companyId !== params.companyId) throw new Error("forbidden");
  if (invoice.status !== "APPROVED") throw new StaffInvoiceError("この請求書は承認済みではありません。");
  return prisma.staffInvoice.update({
    where: { id: invoice.id },
    data: { status: "SUBMITTED", reviewedAt: null, reviewedByUserId: null },
  });
}

// 会社がスタッフごとの扱い（源泉徴収・消費税）を変える。確認待ちの請求書があれば、その金額も今の設定で計算し直す
// （スタッフが入れた内容は変わらず、会社が決める源泉・消費税だけが変わる）。
export async function updateContractorSettings(params: {
  companyId: string;
  staffUserId: string;
  withholding: boolean;
  taxExclusive: boolean;
}) {
  await prisma.companyMembership.update({
    where: { userId_companyId: { userId: params.staffUserId, companyId: params.companyId } },
    data: { contractorWithholding: params.withholding, contractorTaxExclusive: params.taxExclusive },
  });
  const pending = await prisma.staffInvoice.findMany({
    where: { companyId: params.companyId, staffUserId: params.staffUserId, status: "SUBMITTED" },
  });
  for (const inv of pending) {
    const totals = computeStaffInvoiceTotals({
      workLines: inv.workLines as ComputedWorkLine[],
      expenses: sanitizeExpenses(inv.expenses),
      withholding: params.withholding,
      taxExclusive: params.taxExclusive,
    });
    await prisma.staffInvoice.update({
      where: { id: inv.id },
      data: { withholding: params.withholding, taxExclusive: params.taxExclusive, ...totals },
    });
  }
}

// 明細に勤務先を載せるか（会社がスタッフごとに決める）。この請求書と、まだ承認していない請求書・次からの請求書に使う
export async function updateContractorShowWorkplace(params: {
  companyId: string;
  staffUserId: string;
  invoiceId: string;
  showWorkplace: boolean;
}) {
  await prisma.$transaction([
    prisma.companyMembership.update({
      where: { userId_companyId: { userId: params.staffUserId, companyId: params.companyId } },
      data: { contractorInvoiceShowWorkplace: params.showWorkplace },
    }),
    prisma.staffInvoice.updateMany({
      where: {
        companyId: params.companyId,
        staffUserId: params.staffUserId,
        OR: [{ id: params.invoiceId }, { status: { not: "APPROVED" } }],
      },
      data: { showWorkplace: params.showWorkplace },
    }),
  ]);
}

// 給料明細の画面で「この月は請求書を受け取り済み（支払明細は要りません）」と出すため
export async function approvedStaffInvoiceStaffIds(companyId: string, targetMonth: string) {
  const rows = await prisma.staffInvoice.findMany({
    where: { companyId, targetMonth, status: "APPROVED" },
    select: { staffUserId: true },
  });
  return new Set(rows.map((r) => r.staffUserId));
}

// 届いた請求書の確認：提出した時の金額と、今の単価で計算し直した金額が違う勤務と、単価が決まらず基本給で
// 計算している勤務。請求書の金額は提出した時のままなので、単価を直した時は差し戻して出し直してもらう。
export async function checkStaffInvoiceRates(invoice: { companyId: string; staffUserId: string; targetMonth: string; workLines: unknown }) {
  const submitted = (Array.isArray(invoice.workLines) ? invoice.workLines : []) as ComputedWorkLine[];
  if (submitted.length === 0) return { changed: [], unresolved: [] };
  const dates = submitted.map((l) => l.description.slice(0, 10)).sort();
  const start = new Date(`${dates[0]}T00:00:00.000Z`);
  const end = new Date(new Date(`${dates[dates.length - 1]}T00:00:00.000Z`).getTime() + DAY_MS);
  const shiftIds = new Set(submitted.map((l) => l.shiftId));
  const { lines, unresolved } = await computeApprovedWorkLines({
    companyId: invoice.companyId,
    staffUserId: invoice.staffUserId,
    targetMonth: invoice.targetMonth,
    range: { start, end },
    includeCancelPay: true,
  });
  // 勤務の行は勤務ごと、手当の行は勤務と手当の名前ごと、残業・キャンセル補償は勤務と種類ごとに比べる
  const keyOf = (l: ComputedWorkLine) => (l.kind === "ALLOWANCE" ? `${l.shiftId}|${l.description}` : l.kind ? `${l.shiftId}|${l.kind}` : l.shiftId);
  const currentByKey = new Map(lines.filter((l) => shiftIds.has(l.shiftId)).map((l) => [keyOf(l), l]));
  const changed = submitted
    .map((l) => ({ shiftId: keyOf(l), date: l.description.slice(0, 10), before: l.amount, after: currentByKey.get(keyOf(l))?.amount ?? null }))
    .filter((c) => c.after !== null && c.after !== c.before) as { shiftId: string; date: string; before: number; after: number }[];
  return {
    changed,
    unresolved: unresolved.filter((u) => shiftIds.has(u.shiftId)),
  };
}

// 会社が請求書の対象月を変える（スタッフが月を間違えて出した時。提出後・承認後でも変えられる）。
// 中身（勤務の行・金額）はそのまま。変えた先の月より後の勤務が入っていれば変えられない。
export async function changeStaffInvoiceMonth(params: { invoiceId: string; companyId: string; targetMonth: string }) {
  const invoice = await prisma.staffInvoice.findUniqueOrThrow({ where: { id: params.invoiceId } });
  if (invoice.companyId !== params.companyId) throw new Error("forbidden");
  if (invoice.status === "DRAFT") throw new StaffInvoiceError("下書きの請求書は変えられません。");
  const targetMonth = params.targetMonth;
  if (!isValidTargetMonth(targetMonth)) throw new StaffInvoiceError("対象月が正しくありません。");
  if (targetMonth === invoice.targetMonth) return { invoice, fromMonth: invoice.targetMonth };
  const period = await payrollPeriod(invoice.companyId, targetMonth);
  const dates = ((invoice.workLines as { description?: string }[]) ?? [])
    .map((l) => String(l.description ?? "").slice(0, 10))
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();
  const [ty, tm] = targetMonth.split("-").map(Number);
  if (dates.length && new Date(`${dates[dates.length - 1]}T00:00:00.000Z`) >= period.end) {
    throw new StaffInvoiceError(`${ty}年${tm}月より後の勤務が入っているので、${tm}月分にはできません。`);
  }
  const lastDay = new Date(period.end.getTime() - DAY_MS);
  const until = invoice.periodEnd && invoice.periodEnd < lastDay ? invoice.periodEnd : null;
  const first = dates.length ? new Date(`${dates[0]}T00:00:00.000Z`) : null;
  const includesEarlier = Boolean(first && first < period.start);
  const periodRangeLabel =
    includesEarlier || until
      ? `${mdLabel(includesEarlier ? first! : period.start)}〜${mdLabel(until ?? lastDay)}${includesEarlier ? "（前月以前の分を含む）" : ""}`
      : period.rangeLabel;
  const updated = await prisma.$transaction(async (tx) => {
    // 同じ月に何枚も出せるので、変えた先の月の最後の1枚の次にする
    const lastSeq = await tx.staffInvoice.aggregate({
      where: { companyId: invoice.companyId, staffUserId: invoice.staffUserId, targetMonth },
      _max: { sequence: true },
    });
    return tx.staffInvoice.update({
      where: { id: invoice.id },
      data: { targetMonth, sequence: (lastSeq._max.sequence ?? 0) + 1, periodEnd: until, periodRangeLabel },
    });
  });
  return { invoice: updated, fromMonth: invoice.targetMonth };
}

// ---- 会社が作る請求書：会社が下書き → スタッフに確認を依頼 → スタッフが「この内容で発行する」 ----

// 会社の画面で開く1枚の番号：この月の下書き・確認待ちのもの → 無ければ新しい1枚（週払いなどで2枚目以降もある）
export async function companyStaffInvoiceSequence(companyId: string, staffUserId: string, targetMonth: string) {
  const rows = await prisma.staffInvoice.findMany({
    where: { companyId, staffUserId, targetMonth },
    select: { sequence: true, status: true },
    orderBy: { sequence: "asc" },
  });
  const open = rows.find((r) => r.status === "DRAFT" || r.status === "REQUESTED");
  return open?.sequence ?? (rows[rows.length - 1]?.sequence ?? 0) + 1;
}

// 請求する人の名前・住所の最初の値（前に出した請求書 → 契約書 → 登録した名前・住所）
async function issuerDefaults(companyId: string, staffUserId: string, targetMonth: string) {
  const [user, latestContract, previous] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: staffUserId }, select: { name: true, address: true, invoiceRegistrationNumber: true } }),
    prisma.staffContract.findFirst({
      where: { staffUserId, status: { not: "PENDING_CONSENT" }, template: { companyId } },
      orderBy: { createdAt: "desc" },
      select: { partyName: true, partyAddress: true },
    }),
    prisma.staffInvoice.findFirst({
      where: { companyId, staffUserId, targetMonth: { lte: targetMonth }, issuerName: { not: null } },
      orderBy: [{ targetMonth: "desc" }, { sequence: "desc" }],
      select: { issuerName: true, issuerAddress: true },
    }),
  ]);
  return {
    issuerName: previous?.issuerName ?? latestContract?.partyName ?? user.name,
    issuerAddress: previous?.issuerAddress ?? latestContract?.partyAddress ?? user.address ?? null,
    registrationNumber: user.invoiceRegistrationNumber ?? null,
  };
}

// 会社が請求書の下書きを保存する（request=true ならスタッフに確認を依頼する。その時に1件分を精算する）
export async function saveCompanyStaffInvoice(params: {
  companyId: string;
  staffUserId: string;
  targetMonth: string;
  sequence: number;
  userId: string;
  input: { expenses: StaffInvoiceExpense[]; uncheckedShiftIds?: string[]; note: string; withholding?: boolean; taxExclusive?: boolean } | null;
  request: boolean;
}) {
  const { companyId, staffUserId, targetMonth } = params;
  const sequence = Number.isInteger(params.sequence) && params.sequence >= 1 && params.sequence <= 99 ? params.sequence : 1;
  if (!isValidTargetMonth(targetMonth)) throw new StaffInvoiceError("対象月が正しくありません。");
  if (!(await isContractorOf(staffUserId, companyId))) throw new StaffInvoiceError("業務委託の契約のスタッフにだけ請求書を作れます。");
  const existing = await prisma.staffInvoice.findUnique({
    where: { companyId_staffUserId_targetMonth_sequence: { companyId, staffUserId, targetMonth, sequence } },
  });
  if (existing && existing.status !== "DRAFT") {
    throw new StaffInvoiceError(
      existing.status === "REQUESTED" ? "スタッフに確認を依頼中です。直す時は「依頼を取り消す」を押してください。" : "この請求書はもう直せません。",
    );
  }
  let membership = await prisma.companyMembership.findUniqueOrThrow({ where: { userId_companyId: { userId: staffUserId, companyId } } });
  // 源泉徴収・消費税は会社がスタッフごとに決める（次からの請求書にも使う）
  if (
    params.input &&
    typeof params.input.withholding === "boolean" &&
    typeof params.input.taxExclusive === "boolean" &&
    (params.input.withholding !== membership.contractorWithholding || params.input.taxExclusive !== membership.contractorTaxExclusive)
  ) {
    membership = await prisma.companyMembership.update({
      where: { id: membership.id },
      data: { contractorWithholding: params.input.withholding, contractorTaxExclusive: params.input.taxExclusive },
    });
  }
  // input=null（まとめて依頼）：保存してある下書きの中身のまま／まだ無ければ自動で入る中身のまま
  const input = params.input ?? {
    expenses: sanitizeExpenses(existing?.expenses ?? []),
    uncheckedShiftIds: existing ? ((existing.excludedShiftIds as string[]) ?? []) : undefined,
    note: existing?.note ?? "",
  };
  const expenses = await applyInvoiceItemOptions(companyId, staffUserId, sanitizeExpenses(input.expenses));
  const note = input.note.trim().slice(0, 500);
  const computed = await computeStaffInvoiceWorkLines({
    companyId,
    staffUserId,
    targetMonth,
    periodEnd: null,
    excludeInvoiceId: existing?.id ?? null,
    uncheckedShiftIds: new Set((input.uncheckedShiftIds ?? []).filter((id) => typeof id === "string").slice(0, 1000)),
    // まだ作っていない請求書は、前の月以前の分を最初は入れない（画面で開いた時と同じ）
    uncheckEarlierByDefault: !existing && input.uncheckedShiftIds === undefined,
  });
  const workLines = computed.lines;
  if (params.request && workLines.length === 0 && expenses.length === 0) {
    throw new StaffInvoiceError("請求書に入れる勤務がありません。");
  }
  const totals = computeStaffInvoiceTotals({
    workLines,
    expenses,
    withholding: membership.contractorWithholding,
    taxExclusive: membership.contractorTaxExclusive,
  });
  if (params.request && totals.total < 0) throw new StaffInvoiceError("請求金額がマイナスになっています。引く項目の金額を確かめてください。");
  const issuer = existing?.issuerName ? null : await issuerDefaults(companyId, staffUserId, targetMonth);
  const now = new Date();
  const data = {
    workLines,
    expenses,
    note: note || null,
    ...(issuer ?? {}),
    withholding: membership.contractorWithholding,
    taxExclusive: membership.contractorTaxExclusive,
    showWorkplace: membership.contractorInvoiceShowWorkplace,
    ...totals,
    periodRangeLabel: computed.rangeLabel,
    periodEnd: computed.until,
    excludedShiftIds: computed.allLines.filter((l) => !workLines.includes(l)).map((l) => l.shiftId),
    ...(params.request ? { status: "REQUESTED" as const, requestedAt: now, returnReason: null } : {}),
  };
  return prisma.$transaction(async (tx) => {
    const row = existing
      ? await tx.staffInvoice.update({ where: { id: existing.id }, data })
      : await tx.staffInvoice.create({ data: { companyId, staffUserId, targetMonth, sequence, ...data } });
    let charged: "tee" | "quota" | "none" = "none";
    if (params.request) {
      // 1件分の精算は依頼した時（同じ人・同じ月で2回目以降・支払明細を発行済みなら無料）
      if (!row.chargeSettledAt) charged = await settleStaffInvoiceCharge(tx, row, params.userId);
      await tx.staffInvoiceMessage.create({
        data: { staffInvoiceId: row.id, author: "COMPANY", kind: "REQUEST", body: "確認を依頼しました", userId: params.userId, createdAt: now },
      });
    }
    return { invoice: row, charged };
  });
}

// 確認を依頼した時に1件分使うかどうか（画面の確認メッセージ用）
export async function companyStaffInvoiceRequestCost(companyId: string, staffUserId: string, targetMonth: string) {
  return staffInvoiceOpenCost({ companyId, staffUserId, targetMonth, chargeSettledAt: null });
}

// 確認の依頼を取り消して、下書きに戻す（スタッフが発行する前だけ）
export async function cancelStaffInvoiceRequest(params: { companyId: string; invoiceId: string }) {
  const invoice = await prisma.staffInvoice.findUnique({ where: { id: params.invoiceId } });
  if (!invoice || invoice.companyId !== params.companyId) throw new StaffInvoiceError("請求書が見つかりません。");
  if (invoice.status !== "REQUESTED") throw new StaffInvoiceError("スタッフがもう発行したか、確認を依頼していない請求書です。");
  return prisma.staffInvoice.update({ where: { id: invoice.id }, data: { status: "DRAFT", requestedAt: null } });
}

// 会社が下書きを消す（まだ依頼していない下書きだけ）。入っていた勤務は未請求に戻る
export async function deleteCompanyStaffInvoiceDraft(params: { companyId: string; invoiceId: string }) {
  const invoice = await prisma.staffInvoice.findUnique({ where: { id: params.invoiceId } });
  if (!invoice || invoice.companyId !== params.companyId) throw new StaffInvoiceError("請求書が見つかりません。");
  if (invoice.status !== "DRAFT") throw new StaffInvoiceError("下書きだけ消せます。");
  // 依頼した時に精算した記録（無料枠・Teeの数え方）は残す
  if (invoice.chargeSettledAt) throw new StaffInvoiceError("一度確認を依頼した請求書は消せません。直してもう一度依頼してください。");
  await prisma.staffInvoice.delete({ where: { id: invoice.id } });
}

// スタッフが会社の作った請求書を確かめて発行する（名前・住所・登録番号だけ直せる。振込先は今の登録を写す）
export async function issueStaffInvoiceByStaff(params: {
  staffUserId: string;
  invoiceId: string;
  issuerName: string;
  issuerAddress: string;
  registrationNumber: string;
}) {
  const invoice = await prisma.staffInvoice.findUnique({ where: { id: params.invoiceId } });
  if (!invoice || invoice.staffUserId !== params.staffUserId) throw new StaffInvoiceError("請求書が見つかりません。");
  if (invoice.status !== "REQUESTED") throw new StaffInvoiceError("この請求書は、いまは発行できません（会社が直しているところかもしれません）。");
  const issuerName = params.issuerName.trim().slice(0, 100);
  const issuerAddress = params.issuerAddress.trim().slice(0, 200);
  const registrationNumber = params.registrationNumber.trim().toUpperCase().slice(0, 20);
  if (!issuerName) throw new StaffInvoiceError("名前を入力してください。");
  if (!issuerAddress) throw new StaffInvoiceError("住所を入力してください。");
  if (registrationNumber && !/^T\d{13}$/.test(registrationNumber)) {
    throw new StaffInvoiceError("登録番号は「T」と13桁の数字で入力してください（無い場合は空欄のまま）。");
  }
  const membership = await prisma.companyMembership.findUniqueOrThrow({
    where: { userId_companyId: { userId: params.staffUserId, companyId: invoice.companyId } },
  });
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    // 登録番号は本人の情報として覚えておき、次の請求書（他の会社宛ても）に自動で入れる
    await tx.user.update({ where: { id: params.staffUserId }, data: { invoiceRegistrationNumber: registrationNumber || null } });
    const updated = await tx.staffInvoice.update({
      where: { id: invoice.id },
      data: {
        issuerName,
        issuerAddress,
        registrationNumber: registrationNumber || null,
        bankName: membership.bankName,
        branchName: membership.branchName,
        accountType: membership.accountType,
        accountNumber: membership.accountNumber,
        accountHolderName: membership.accountHolderName,
        status: "APPROVED",
        submittedAt: now,
        reviewedAt: now,
        returnReason: null,
      },
    });
    await tx.staffInvoiceMessage.create({
      data: { staffInvoiceId: invoice.id, author: "STAFF", kind: "ISSUE", body: "この内容で発行しました", userId: params.staffUserId, createdAt: now },
    });
    return updated;
  });
}

// スタッフが「直してほしい」と会社に返す（会社の下書きに戻る）
export async function askStaffInvoiceFix(params: { staffUserId: string; invoiceId: string; reason: string }) {
  const invoice = await prisma.staffInvoice.findUnique({ where: { id: params.invoiceId } });
  if (!invoice || invoice.staffUserId !== params.staffUserId) throw new StaffInvoiceError("請求書が見つかりません。");
  if (invoice.status !== "REQUESTED") throw new StaffInvoiceError("この請求書は、いまは返せません。");
  const reason = params.reason.trim().slice(0, 500);
  if (!reason) throw new StaffInvoiceError("直してほしいところを書いてください。");
  return prisma.$transaction(async (tx) => {
    const updated = await tx.staffInvoice.update({
      where: { id: invoice.id },
      data: { status: "DRAFT", requestedAt: null, returnReason: reason },
    });
    await tx.staffInvoiceMessage.create({
      data: { staffInvoiceId: invoice.id, author: "STAFF", kind: "FIX_REQUEST", body: reason, userId: params.staffUserId, snapshot: staffInvoiceSnapshot(invoice) },
    });
    return updated;
  });
}

// その月の業務委託のスタッフに、まとめて確認を依頼する（下書きはそのまま、まだ作っていない人は自動で入る中身で）。
// 入れる勤務が無い人は飛ばす。Teeが足りなくなったら、そこで止める。
export async function requestAllCompanyStaffInvoices(params: { companyId: string; targetMonth: string; staffUserIds: string[]; userId: string }) {
  const contractorIds = await listContractorStaffIds(params.companyId, params.staffUserIds);
  const requested: string[] = [];
  let skipped = 0;
  let stoppedForTee = false;
  for (const staffUserId of contractorIds) {
    const sequence = await companyStaffInvoiceSequence(params.companyId, staffUserId, params.targetMonth);
    const existing = await prisma.staffInvoice.findUnique({
      where: { companyId_staffUserId_targetMonth_sequence: { companyId: params.companyId, staffUserId, targetMonth: params.targetMonth, sequence } },
      select: { status: true },
    });
    if (existing?.status === "REQUESTED") continue;
    try {
      const { invoice } = await saveCompanyStaffInvoice({
        companyId: params.companyId,
        staffUserId,
        targetMonth: params.targetMonth,
        sequence,
        userId: params.userId,
        input: null,
        request: true,
      });
      requested.push(invoice.id);
    } catch (e) {
      if (e instanceof Error && e.message === "insufficient_tee_balance") {
        stoppedForTee = true;
        break;
      }
      if (e instanceof StaffInvoiceError) {
        skipped += 1;
        continue;
      }
      throw e;
    }
  }
  return { requested, skipped, stoppedForTee };
}

// 会社の画面の「業務委託の請求書」の欄：業務委託のスタッフごとの、この月の請求書の様子
export async function listCompanyStaffInvoiceRows(companyId: string, targetMonth: string, staffUserIds: string[]) {
  const contractorIds = await listContractorStaffIds(companyId, staffUserIds);
  if (contractorIds.size === 0) return [];
  const [users, invoices] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: [...contractorIds] } }, select: { id: true, name: true } }),
    prisma.staffInvoice.findMany({
      where: { companyId, targetMonth, staffUserId: { in: [...contractorIds] }, status: { in: ["DRAFT", "REQUESTED", "SUBMITTED", "APPROVED"] } },
      select: { id: true, staffUserId: true, status: true, sequence: true, returnReason: true },
    }),
  ]);
  const byStaff = new Map(invoices.filter((i) => i.status === "DRAFT" || i.status === "REQUESTED").map((i) => [i.staffUserId, i]));
  const issued = new Set(invoices.filter((i) => i.status === "SUBMITTED" || i.status === "APPROVED").map((i) => i.staffUserId));
  return users
    .map((u) => {
      const inv = byStaff.get(u.id);
      return {
        staffUserId: u.id,
        staffName: u.name,
        status: inv ? (inv.status as "DRAFT" | "REQUESTED") : issued.has(u.id) ? ("ISSUED" as const) : null,
        // スタッフから「直してほしい」と返ってきた下書き
        fixRequested: Boolean(inv && inv.status === "DRAFT" && inv.returnReason),
      };
    })
    .sort((a, b) => a.staffName.localeCompare(b.staffName, "ja"));
}
