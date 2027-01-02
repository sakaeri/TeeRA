import "server-only";
import { normalizeRounding, roundWorkedMinutes, type TimeRounding } from "@/lib/timeRounding";
import { clientTaskRounding } from "@/lib/domain/invoicing";
import { overtimeHourlyRate, overtimeHours, overtimeRuleFrom } from "@/lib/overtime";
import { closingPeriod } from "@/lib/closingPeriod";
import { applyLineOrder } from "@/lib/invoiceLineGrouping";
import { isWholeDays } from "@/lib/paidLeaveDays";
import { prisma } from "@/lib/prisma";
import { postLedgerEntry } from "@/lib/domain/wallet";
import { resolveRateVersion, resolveContractWageVersion, pickStaffTaskRate, isRateEndedAt, firstPricedEffectiveFrom } from "@/lib/domain/contracts";
import { isWeekendOrHoliday } from "@/lib/holidays";
import { isPaidLeaveConfigured, recordPaidLeaveUsageDelta, syncProvisionalHireDate } from "@/lib/domain/paidLeave";
import { hasRemainingPdfQuota } from "@/lib/domain/plans";
import type { EmploymentType } from "@/generated/prisma/enums";
import type { Prisma } from "@/generated/prisma/client";

const FIXED_DEDUCTION_LABELS = ["社会保険料", "厚生年金", "雇用保険料", "所得税", "市県民税"];
// 業務委託（支払明細書）は社会保険・雇用保険の対象外なので、源泉徴収だけを初期項目にする
const CONTRACTOR_DEDUCTION_LABELS = ["源泉所得税"];

// 支払日（"YYYY-MM-DD"）を1か月後の同じ日にする（月末を超える日は月末に寄せる）。
// 日付でない昔の手入力（「翌月25日」など）は引き継がない。
export function nextMonthPaymentDay(paymentDay: string | null | undefined): string | null {
  const m = paymentDay?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const lastDay = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
  const next = new Date(Date.UTC(y, mo, Math.min(d, lastDay)));
  return next.toISOString().slice(0, 10);
}

// ratePercentは「雇用保険料」欄で率を入力して金額を自動計算したときの
// 表示用の値（SalarySlipEditor.tsx参照）。計算には使わず、再表示だけに使う。
// quantity/unitPriceも同様に、数量×単価で追加した控除項目の表示用の値
// （どちらも無い場合は金額を直接入力したもの）。
// auto：勤務に付けた「給料から引くもの」（食堂の利用など）から自動で入れた控除。明細を開くたびに作り直す（手では直さない）
export type DeductionItem = { id: string; label: string; amount: number; ratePercent?: number; quantity?: number; unitPrice?: number; auto?: boolean };

export const AUTO_DEDUCTION_PREFIX = "auto-";

// 勤務に付けた「給料から引くもの」を、名前×金額ごとに「名前 ×回数 × 金額」の控除にまとめる
export function autoDeductionItems(uses: { allowanceId: string; name: string; amount: number }[]): DeductionItem[] {
  const byKey = new Map<string, DeductionItem>();
  for (const u of uses) {
    const key = `${u.allowanceId}-${u.amount}`;
    const item = byKey.get(key);
    if (item) {
      item.quantity = (item.quantity ?? 0) + 1;
      item.amount += u.amount;
    } else {
      byKey.set(key, { id: `${AUTO_DEDUCTION_PREFIX}${key}`, label: u.name, quantity: 1, unitPrice: u.amount, amount: u.amount, auto: true });
    }
  }
  return [...byKey.values()];
}

// 今の控除の自動の分だけを入れ替える（手で入れた控除・並びはそのまま。自動の分は手で入れた控除の後ろ）
export function mergeAutoDeductions(current: DeductionItem[], auto: DeductionItem[]): DeductionItem[] {
  return [...current.filter((d) => !d.auto), ...auto];
}

// 会社の給料の締め日（payrollClosingDay）で「◯月分」の対象期間を決める（末日締めならその月の1日〜末日）。
// 業務委託スタッフの請求書も同じ締め日を使う。
export async function payrollPeriod(companyId: string, targetMonth: string) {
  const company = await prisma.company.findUnique({ where: { id: companyId }, select: { payrollClosingDay: true } });
  return closingPeriod(targetMonth, company?.payrollClosingDay);
}

const DAY_MS = 24 * 3600e3;
const md = (d: Date) => `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
const ymd = (d: Date) => d.toISOString().slice(0, 10);

// 支払明細の対象期間（週払いで同じ月に何枚も作る時は、前の明細の「◯日まで」の次の日から、この明細の「◯日まで」）。
// end は次の日の0時（含まない）。勤務を拾うのは月の初めから（前の明細に入った勤務は除く）なので、
// 後から承認した前の週の勤務も次の明細に入る。label は1枚目で締め日まで・締め日が末日なら null
export async function salarySlipRange(slip: { companyId: string; staffUserId: string; targetMonth: string; sequence: number; periodEnd: string | null; includedShiftIds?: unknown }) {
  const period = await payrollPeriod(slip.companyId, slip.targetMonth);
  const lastDay = new Date(period.end.getTime() - DAY_MS);
  const prev =
    slip.sequence > 1
      ? await prisma.salarySlip.findFirst({
          where: { companyId: slip.companyId, staffUserId: slip.staffUserId, targetMonth: slip.targetMonth, sequence: { lt: slip.sequence } },
          orderBy: { sequence: "desc" },
          select: { periodEnd: true },
        })
      : null;
  const prevEnd = parseYmd(prev?.periodEnd);
  const start = prevEnd && prevEnd >= period.start && prevEnd < lastDay ? new Date(prevEnd.getTime() + DAY_MS) : period.start;
  const until = parseYmd(slip.periodEnd);
  const last = until && until >= start && until < lastDay ? until : lastDay;
  const end = new Date(last.getTime() + DAY_MS);
  // 前の月を途中までにして、その残りの勤務をこの明細に入れた時は、その日からの期間にする（例：11/28〜12/4）
  const leftoverStart = slip.sequence === 1 ? await includedLeftoverStart(slip, period.start) : null;
  const labelStart = leftoverStart ?? start;
  const whole = labelStart.getTime() === period.start.getTime() && last.getTime() === lastDay.getTime();
  return {
    period,
    start,
    end,
    // 日付の選び方（この日から・この日まで）
    firstDay: ymd(start),
    lastDay: ymd(last),
    monthLastDay: ymd(lastDay),
    label: whole ? period.rangeLabel : `${md(labelStart)}〜${md(last)}`,
    // PDF・請求書に書く実際の期間（1か月分のままなら null）
    partLabel: whole ? null : `${md(labelStart)}〜${md(last)}`,
    // 画面に出す「〜12/7」（始まりは前の月の残りを入れることもあるので書かない）
    untilLabel: `〜${md(last)}`,
  };
}

// 前の月のいちばん後の明細の「◯日まで」（途中までにした時だけ。その後の勤務が「前の月の残り」）
async function previousMonthCutoff(slip: { companyId: string; staffUserId: string }, targetMonth: string) {
  const last = await prisma.salarySlip.findFirst({
    where: { companyId: slip.companyId, staffUserId: slip.staffUserId, targetMonth },
    orderBy: { sequence: "desc" },
    select: { periodEnd: true, status: true },
  });
  return last && last.status !== "DRAFT" ? parseYmd(last.periodEnd) : null;
}

// この明細に入れた勤務が全部「前の月の残り」なら、そのいちばん早い日
async function includedLeftoverStart(slip: { companyId: string; staffUserId: string; targetMonth: string; includedShiftIds?: unknown }, periodStart: Date) {
  const ids = stringList(slip.includedShiftIds);
  if (ids.length === 0) return null;
  const cutoff = await previousMonthCutoff(slip, previousTargetMonth(slip.targetMonth));
  if (!cutoff) return null;
  const shifts = await prisma.shift.findMany({ where: { id: { in: ids } }, select: { date: true } });
  if (shifts.length === 0 || shifts.some((x) => x.date <= cutoff || x.date >= periodStart)) return null;
  return shifts.reduce((a, b) => (b.date < a ? b.date : a), shifts[0].date);
}

function parseYmd(value: string | null | undefined) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

// 同じ月の、ほかの支払明細（週払いの前後の分）に入っている・✕で外した勤務
async function otherSlipsShiftIds(slip: { id: string; companyId: string; staffUserId: string; targetMonth: string }) {
  const others = await prisma.salarySlip.findMany({
    where: { companyId: slip.companyId, staffUserId: slip.staffUserId, targetMonth: slip.targetMonth, id: { not: slip.id } },
    select: { excludedShiftIds: true, lines: { where: { shiftId: { not: null } }, select: { shiftId: true } } },
  });
  const ids = new Set<string>();
  for (const o of others) {
    for (const id of stringList(o.excludedShiftIds)) ids.add(id);
    for (const l of o.lines) if (l.shiftId) ids.add(l.shiftId);
  }
  return ids;
}

// シフトの日付時点で有効だった契約（＝基本給バージョン）を解決する必要が
// あるため、ACTIVE/ENDEDを問わず全契約を取得し、呼び出し側でシフトごとに
// 日付解決する。「現在ACTIVEな契約」だけを見ると、契約満了→期間を空けて
// 再雇用のように同じスタッフが時系列で複数の契約を持つケースで、過去分の
// 再計算が別の契約の単価に化けたり（新しい契約がACTIVEな場合）、終了済み
// 契約の期間の過去分が計算できなくなったり（ACTIVEな契約が無い場合）する。
// PENDING_CONSENT（本人がまだ同意していない契約）は対象外— 同意前の契約
// 内容で給与が計算されてしまわないようにする。
async function contractsWithWageVersions(companyId: string, staffUserId: string) {
  return prisma.staffContract.findMany({
    where: { staffUserId, template: { companyId }, status: { not: "PENDING_CONSENT" } },
    include: { template: true, wageVersions: true },
    orderBy: { createdAt: "desc" },
  });
}

type ContractWithWageVersions = Awaited<ReturnType<typeof contractsWithWageVersions>>[number];

// 給与明細PDFのタイトルを「給与明細書」→「支払明細書」に切り替えるかの
// 判定用 — 対象月の契約（pickContractForPeriod。月の途中で終わった時はその契約）の
// 雇用形態を返す（該当する契約が無ければnull）。支払日・件名と違い、雇用形態は契約の属性のまま扱う
// （手入力に切り離した支払日・備考とは別物）。
export async function getEmploymentType(
  companyId: string,
  staffUserId: string,
  targetMonth: string,
): Promise<EmploymentType | null> {
  const contracts = await contractsWithWageVersions(companyId, staffUserId);
  const picked = pickContractForPeriod(contracts, await payrollPeriod(companyId, targetMonth));
  return picked?.contract.template.employmentType ?? null;
}

// SHIFT行のdescriptionはregenerateShiftLinesが常にこの形式で自動生成する
// （管理者が直接書き換えることはできない — updateLineはhours/rateのみ対応）
// ため、安全に分解できる: "YYYY-MM-DD 勤務（業務内容）" または日給なら
// 末尾に「（日給）」が付く。
const DAILY_WAGE_SUFFIX = "（日給）";
function parseAutoShiftDescription(description: string): { taskName: string | null; isDaily: boolean } {
  const isDaily = description.endsWith(DAILY_WAGE_SUFFIX);
  const base = isDaily ? description.slice(0, -DAILY_WAGE_SUFFIX.length) : description;
  const match = base.match(/^\d{4}-\d{2}-\d{2} 勤務(?:（(.+)）)?$/);
  return { taskName: match?.[1] ?? null, isDaily };
}

// 給与明細PDFに渡すためのshiftId→勤務先名の対応表。companyRelationshipIdが
// 無ければ社内勤務（自社スタッフとしての勤務）。roster.ts等の
// workplaceName解決と同じ考え方（クライアント企業が未登録ならproxyNameに
// フォールバック）。
export async function resolveWorkplaceNamesByShiftId(shiftIds: string[]): Promise<Map<string, string | null>> {
  if (shiftIds.length === 0) return new Map();
  const shifts = await prisma.shift.findMany({
    where: { id: { in: shiftIds } },
    select: {
      id: true,
      companyRelationship: { select: { clientCompany: { select: { name: true } }, proxyName: true } },
    },
  });
  return new Map(
    shifts.map((s) => [s.id, s.companyRelationship?.clientCompany?.name ?? s.companyRelationship?.proxyName ?? null]),
  );
}

// unit：勤務の行は時給なら HOUR（時間）、日給なら DAY（日）。手で足した行は単位なし
// mixedRate：同じ名前の手当で金額が日によって違う時（チップなど）。1行にまとめ、単価は出さずに回数と合計だけ載せる
export type SalarySlipPdfLine = { description: string; hours: number; rate: number; amount: number; unit?: "HOUR" | "DAY" | "COUNT" | null; mixedRate?: boolean };

// PDFの行の目印（▲▼で並べ替えた順を覚えておくため）。同じ内容・単価の行は1つにまとまるので、内容と単価で見分ける
export function salarySlipPdfLineKey(l: { description: string; rate: number }) {
  return `${l.description}__${l.rate}`;
}

// 保存した並び順どおりに並べる（並び順に無い行は元の順で後ろに付ける）
export function orderSalarySlipPdfLines<T extends { description: string; rate: number }>(lines: T[], lineOrder: unknown): T[] {
  return applyLineOrder(lines.map((l) => ({ orderKey: salarySlipPdfLineKey(l), line: l })), lineOrder).map((r) => r.line);
}

// SHIFT行は「勤務先（業務内容）」×単価でまとめて1行に合算する（1日ごとの内訳は
// PDFでは冗長なため）。日給は「勤務先（業務内容）（日給）」として別の行にし、数量＝日数。
// CUSTOM行（手動追加分）もそのまま個別に残す。画面上の編集欄（シフトごと
// に時間を直す一覧）は対象外 — グループ化するのはPDF出力のときだけ。
// groupShiftLines=false（1件ずつ）のときは、シフト1件ずつを「日付 勤務先（業務内容）」で載せる。
type SalarySlipLineInput = { kind?: string; shiftId?: string | null; description: string; hours: number; rate: number; amount: number };

export function buildSalarySlipPdfGroups<T extends SalarySlipLineInput>(
  lines: T[],
  workplaceByShiftId: Map<string, string | null>,
  options: { groupShiftLines?: boolean; showWorkplace?: boolean } = {},
): { row: SalarySlipPdfLine; members: T[] }[] {
  const grouped = new Map<string, SalarySlipPdfLine>();
  const result: SalarySlipPdfLine[] = [];
  // まとめた行ごとの、元の明細の行（画面で▽を開いて1件ずつ直すため）
  const members = new Map<SalarySlipPdfLine, T[]>();
  const add = (row: SalarySlipPdfLine, line: T) => {
    result.push(row);
    members.set(row, [line]);
  };
  const groupShiftLines = options.groupShiftLines ?? true;
  const showWorkplace = options.showWorkplace ?? true;

  // シフトの行は日付順にする（作られた順だと日付がばらばらに並ぶため）
  const dateOf = (d: string) => d.match(/^\d{4}-\d{2}-\d{2}/)?.[0] ?? "";
  const ordered = [...lines].sort((a, b) =>
    a.kind === "SHIFT" && b.kind === "SHIFT" ? dateOf(a.description).localeCompare(dateOf(b.description)) : 0,
  );
  // 手当・キャンセル補償の行は勤務の行のあとにまとめて載せる（まとめる時は「帯同手当」×回数）
  const allowanceLines = ordered
    .filter((l) => l.kind === "ALLOWANCE" || l.kind === "CANCEL_PAY")
    .sort((a, b) => dateOf(a.description).localeCompare(dateOf(b.description)));

  for (const line of ordered) {
    if (line.kind === "ALLOWANCE" || line.kind === "CANCEL_PAY" || line.kind === "OVERTIME") continue;
    if (line.kind !== "SHIFT" || !line.shiftId) {
      add({ description: line.description, hours: line.hours, rate: line.rate, amount: line.amount }, line);
      continue;
    }
    const { isDaily } = parseAutoShiftDescription(line.description);
    if (!groupShiftLines) {
      const date = line.description.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
      const description = date
        ? `${date} ${workLineLabel(line.description, workplaceByShiftId.get(line.shiftId) ?? null, showWorkplace)}${isDaily ? DAILY_WAGE_SUFFIX : ""}`
        : line.description;
      add({ description, hours: line.hours, rate: line.rate, amount: line.amount, unit: isDaily ? "DAY" : "HOUR" }, line);
      continue;
    }
    // 日給も「勤務先（業務内容）（日給）」×単価でまとめる（数量＝日数）。業務内容だけの時は勤務先が違ってもまとめる
    const label = `${workLineLabel(line.description, workplaceByShiftId.get(line.shiftId) ?? null, showWorkplace)}${isDaily ? DAILY_WAGE_SUFFIX : ""}`;
    const key = `${label}__${line.rate}`;
    const existing = grouped.get(key);
    if (existing) {
      members.get(existing)!.push(line);
      existing.hours += line.hours;
      existing.amount += line.amount;
    } else {
      const fresh: SalarySlipPdfLine = { description: label, hours: line.hours, rate: line.rate, amount: line.amount, unit: isDaily ? "DAY" : "HOUR" };
      grouped.set(key, fresh);
      add(fresh, line);
    }
  }
  // 残業の行は「残業（業務内容）」×時給でまとめる（数量＝時間）
  const groupedOvertime = new Map<string, SalarySlipPdfLine>();
  for (const line of ordered.filter((l) => l.kind === "OVERTIME")) {
    const name = line.description.replace(/^\d{4}-\d{2}-\d{2} /, "");
    if (!groupShiftLines) {
      add({ description: line.description, hours: line.hours, rate: line.rate, amount: line.amount, unit: "HOUR" }, line);
      continue;
    }
    const key = `${name}__${line.rate}`;
    const existing = groupedOvertime.get(key);
    if (existing) {
      members.get(existing)!.push(line);
      existing.hours = Math.round((existing.hours + line.hours) * 100) / 100;
      existing.amount += line.amount;
    } else {
      const fresh: SalarySlipPdfLine = { description: name, hours: line.hours, rate: line.rate, amount: line.amount, unit: "HOUR" };
      groupedOvertime.set(key, fresh);
      add(fresh, line);
    }
  }
  // 手当は名前でまとめる（チップのように日によって金額が違っても1行。その時は単価を出さず回数と合計）
  const groupedAllowances = new Map<string, SalarySlipPdfLine>();
  for (const line of allowanceLines) {
    const name = line.description.replace(/^\d{4}-\d{2}-\d{2} /, "");
    if (!groupShiftLines) {
      add({ description: line.description, hours: line.hours, rate: line.rate, amount: line.amount, unit: "COUNT" }, line);
      continue;
    }
    const key = `${line.kind}__${name}`;
    const existing = groupedAllowances.get(key);
    if (existing) {
      members.get(existing)!.push(line);
      existing.hours += line.hours;
      existing.amount += line.amount;
      if (existing.rate !== line.rate) {
        existing.mixedRate = true;
        existing.rate = 0;
      }
    } else {
      const fresh: SalarySlipPdfLine = { description: name, hours: line.hours, rate: line.rate, amount: line.amount, unit: "COUNT" };
      groupedAllowances.set(key, fresh);
      add(fresh, line);
    }
  }
  return result.map((row) => ({ row, members: members.get(row)! }));
}

export function buildSalarySlipPdfLines(
  lines: SalarySlipLineInput[],
  workplaceByShiftId: Map<string, string | null>,
  options: { groupShiftLines?: boolean; showWorkplace?: boolean } = {},
): SalarySlipPdfLine[] {
  return buildSalarySlipPdfGroups(lines, workplaceByShiftId, options).map((g) => g.row);
}

// 勤務の行の「何をしたか」の部分（日付・（日給）は含まない）。
// 勤務先を載せる時は「勤務先（業務内容）」、業務内容だけの時は「業務内容」（業務内容が無ければ「勤務」）
export function workLineLabel(description: string, workplace: string | null, showWorkplace: boolean) {
  const { taskName } = parseAutoShiftDescription(description);
  if (!showWorkplace) return taskName ?? "勤務";
  const place = workplace ?? "社内";
  return taskName ? `${place}（${taskName}）` : place;
}

// 複数の契約の中から指定日時点で有効だったものを1つ選ぶ（契約期間の
// start/endで判定）。期間が重複するデータ不整合がある場合は契約開始日が
// 新しい方を優先する。
function pickContractForDate(contracts: ContractWithWageVersions[], date: Date): ContractWithWageVersions | null {
  let best: ContractWithWageVersions | null = null;
  for (const c of contracts) {
    const contractStart = c.contractStartDate ?? c.template.contractStartDate;
    if (contractStart > date) continue;
    const contractEnd = c.contractEndDate ?? c.template.contractEndDate;
    if (contractEnd && contractEnd < date) continue;
    const bestStart = best ? (best.contractStartDate ?? best.template.contractStartDate) : null;
    if (!best || contractStart > bestStart!) best = c;
  }
  return best;
}

// 対象月の契約：締めの日に有効な契約。その日までに終わっていれば（月の途中で退職した時など）、その月にかかっていた契約のうち最後のもの。
// date＝その契約で賃金を決める日、endedAt＝月の途中で終わった時の終了日
function pickContractForPeriod(contracts: ContractWithWageVersions[], period: { start: Date; end: Date }) {
  const lastDay = new Date(period.end.getTime() - 24 * 3600e3);
  const current = pickContractForDate(contracts, lastDay);
  if (current) return { contract: current, date: lastDay, endedAt: null };
  let best: { contract: ContractWithWageVersions; date: Date; endedAt: Date } | null = null;
  for (const c of contracts) {
    const end = c.contractEndDate ?? c.template.contractEndDate;
    if (!end || end < period.start || end > lastDay) continue;
    if ((c.contractStartDate ?? c.template.contractStartDate) > end) continue;
    if (!best || end > best.date) best = { contract: c, date: end, endedAt: end };
  }
  return best;
}

// スタッフ×業務内容の単価テーブル。登録が無ければ雇用契約の基本単価
// （defaultWageRate）にフォールバックする。

// source: 業務内容名を一括変更するとき、どちらのフィールドを直せば計算に
// 反映されるかを示す（業務報告で選び直されていればworkReport側、なければ
// shift側 — effectiveTaskNameの解決ロジックと対応）。
export type UnresolvedSalaryShift = {
  shiftId: string;
  workReportId: string;
  date: string;
  taskName: string;
  source: "workReport" | "shift";
  // その場で単価を入れる時の勤務先（社内はnull）と、既にある単価の行・その開始日（勤務日より後から始まっている時）
  companyRelationshipId: string | null;
  rateId: string | null;
  rateStartsFrom: string | null;
  // 勤務先の名前（「●●のA業務は基本給と同じでいいですか？」）
  workplaceName?: string;
};

// kind="ALLOWANCE"は勤務に付けた手当の行（description＝「YYYY-MM-DD 手当の名前」、hours＝1、rate＝金額）
// kind="CANCEL_PAY"はキャンセルになった勤務のキャンセル補償（description＝「YYYY-MM-DD キャンセル補償」）
// kind="OVERTIME"は残業の行（description＝「YYYY-MM-DD 残業（業務内容）」、hours＝残業の時間、rate＝残業の時給）
export type ComputedWorkLine = { shiftId: string; description: string; hours: number; rate: number; amount: number; kind?: "ALLOWANCE" | "CANCEL_PAY" | "OVERTIME" };

export function isAllowanceLine(l: { kind?: string }) {
  return l.kind === "ALLOWANCE";
}

export function isCancelPayLine(l: { kind?: string }) {
  return l.kind === "CANCEL_PAY";
}

export function isOvertimeLine(l: { kind?: string }) {
  return l.kind === "OVERTIME";
}

// 勤務ごとに自動で作り直す行（手当・キャンセル補償・残業）
// ✕で外した自動の項目を覚えておくキー（手当・残業は勤務と内容ごと、月給は1つ、勤務から入る控除はその控除のid）
export const MONTHLY_SALARY_KEY = "MONTHLY_SALARY";
// 手で入れた月給の行（名前で見分ける）
const MANUAL_MONTHLY_LINE = /月給|基本給/;
export function extraLineKey(l: { kind?: string | null; shiftId?: string | null; description: string }) {
  return `${l.kind}|${l.shiftId ?? ""}|${l.description}`;
}
export function autoDeductionKey(id: string) {
  return `DEDUCTION|${id}`;
}
function excludedKeysOf(value: unknown) {
  return new Set(Array.isArray(value) ? (value as unknown[]).filter((v): v is string => typeof v === "string") : []);
}

function isAutoExtraLine(l: { kind?: string }) {
  return l.kind === "ALLOWANCE" || l.kind === "CANCEL_PAY" || l.kind === "OVERTIME";
}

// 勤務の行（手当・キャンセル補償ではない行）
export function isShiftWorkLine(l: { kind?: string }) {
  return !l.kind;
}

// 対象期間にキャンセルになった勤務の、スタッフへのキャンセル補償の行。
// 給料明細を作る画面の「この月のキャンセル」で額を入れて「明細に入れる」を押したものだけ
async function computeCancelPayLines(params: {
  companyId: string;
  staffUserId: string;
  start: Date;
  end: Date;
  excludedShiftIds?: Set<string>;
  excludedCancelPayShiftIds?: Set<string>;
}): Promise<ComputedWorkLine[]> {
  const shifts = await prisma.shift.findMany({
    where: {
      companyId: params.companyId,
      staffUserId: params.staffUserId,
      date: { gte: params.start, lt: params.end },
      cancellation: { is: { staffPayAmount: { gt: 0 } } },
    },
    include: { cancellation: true, workReport: { select: { taskName: true } } },
  });
  return shifts
    .filter((s) => !params.excludedShiftIds?.has(s.id) && !params.excludedCancelPayShiftIds?.has(s.id))
    .map((s) => {
      const amount = s.cancellation!.staffPayAmount!;
      return {
        shiftId: s.id,
        kind: "CANCEL_PAY" as const,
        description: `${s.date.toISOString().slice(0, 10)} キャンセル補償`,
        hours: 1,
        rate: amount,
        amount,
      };
    });
}

// 給料明細の「この月のキャンセル」：対象期間にキャンセルになった勤務のうち、まだキャンセル補償を明細に入れていないもの
export async function listPayrollCancellations(params: { companyId: string; staffUserId: string; targetMonth: string; excludedShiftIds?: unknown }) {
  const { start, end } = await payrollPeriod(params.companyId, params.targetMonth);
  // ✕で外した（払わないことにした）キャンセルは出さない
  const skipped = new Set(Array.isArray(params.excludedShiftIds) ? (params.excludedShiftIds as unknown[]).filter((v): v is string => typeof v === "string") : []);
  const shifts = await prisma.shift.findMany({
    where: {
      companyId: params.companyId,
      staffUserId: params.staffUserId,
      date: { gte: start, lt: end },
      cancellation: { is: { OR: [{ staffPayAmount: null }, { staffPayAmount: { lte: 0 } }] } },
    },
    include: { cancellation: true, workReport: { select: { taskName: true, enteredByCompanyUserId: true } } },
    orderBy: { date: "asc" },
  });
  const workplaces = await resolveWorkplaceNamesByShiftId(shifts.map((s) => s.id));
  // 依頼主への請求書でどうしたか（請求書に入れた額・✕で「請求しない」にした）を、そのまま見せる
  const shiftIds = shifts.map((s) => s.id);
  const relIds = [...new Set(shifts.map((s) => s.companyRelationshipId).filter((id): id is string => Boolean(id)))];
  const [billedLines, invoices] = await Promise.all([
    prisma.invoiceLine.findMany({
      where: { shiftId: { in: shiftIds }, description: { endsWith: "キャンセル料" }, invoice: { issuingCompanyId: params.companyId } },
      select: { shiftId: true, amount: true },
    }),
    relIds.length
      ? prisma.invoice.findMany({ where: { issuingCompanyId: params.companyId, companyRelationshipId: { in: relIds } }, select: { excludedShiftIds: true } })
      : [],
  ]);
  const billedAmount = new Map(billedLines.map((l) => [l.shiftId, l.amount]));
  const notBilled = new Set(invoices.flatMap((i) => (Array.isArray(i.excludedShiftIds) ? (i.excludedShiftIds as string[]) : [])));
  return shifts.filter((s) => !skipped.has(s.id)).map((s) => {
    const c = s.cancellation!;
    const billed = billedAmount.get(s.id);
    return {
      shiftId: s.id,
      date: s.date.toISOString().slice(0, 10),
      who: workplaces.get(s.id) ?? "社内",
      taskName: s.workReport?.taskName ?? s.taskName,
      reasonLabel: cancellationReasonText(c, Boolean(s.workReport?.enteredByCompanyUserId)),
      hintLabel:
        billed != null && billed > 0
          ? `依頼主に請求したキャンセル料：${billed.toLocaleString()}円`
          : notBilled.has(s.id)
            ? "依頼主には請求しないことにしました"
            : s.companyRelationshipId
              ? "依頼主への請求はまだ決めていません"
              : null,
      suggestedAmount: null,
      note: c.note ?? "",
    };
  });
}

function cancellationReasonText(c: { source: string; transferredByStaff: boolean }, enteredByCompany: boolean) {
  if (c.transferredByStaff) return "振替（スタッフが別の現場に変更）";
  if (c.source === "CLIENT_APP") return "依頼主取消（アプリ）";
  if (c.source === "CLIENT_REPORTED") return "依頼主取消（電話等）";
  if (c.source === "STAFF_REPORTED") return enteredByCompany ? "勤務先キャンセル（会社が入力）" : "勤務先キャンセル（スタッフ報告）";
  return "自社都合";
}

// 対象月の承認済みの業務報告から、勤務の行（単価×時間/日数）を計算する。給与明細（regenerateShiftLines）と、
// 業務委託のスタッフが出す請求書（staffInvoices.ts）の両方で使う — どちらも同じ単価で計算されるようにするため。
// 単価の決め方：その業務内容・勤務先のスタッフ個別の単価（土日祝の単価を含む）→無ければ雇用契約の基本給。
// 雇用契約が無い・月給（日々のシフトでは計上しない）・実働0時間の勤務は行にしない。
export async function computeApprovedWorkLines(params: {
  companyId: string;
  staffUserId: string;
  targetMonth: string;
  excludedShiftIds?: Set<string>;
  // 対象月の期間の代わりに使う期間（スタッフの請求書：前月以前の未請求分も入れる・◯日まで）
  range?: { start: Date; end: Date };
  // キャンセル補償の行も入れる（給料明細・業務委託のスタッフの請求書）
  includeCancelPay?: boolean;
  // キャンセル補償の行だけ外す勤務（スタッフの請求書に入れたキャンセル補償）。勤務の行とは別に数える
  excludedCancelPayShiftIds?: Set<string>;
  // 期間の外でも入れる勤務（前の月までに明細に入っていなかった勤務を、この明細に入れたもの）
  extraShiftIds?: string[];
}): Promise<{ lines: ComputedWorkLine[]; unresolved: UnresolvedSalaryShift[]; hasContract: boolean; deductionUses: { allowanceId: string; name: string; amount: number }[] }> {
  const { start, end } = params.range ?? (await payrollPeriod(params.companyId, params.targetMonth));
  const reports = await prisma.workReport.findMany({
    where: {
      staffUserId: params.staffUserId,
      outcome: "WORKED",
      approvalStatus: "APPROVED",
      ...(params.extraShiftIds && params.extraShiftIds.length > 0
        ? { OR: [{ shift: { companyId: params.companyId, date: { gte: start, lt: end } } }, { shiftId: { in: params.extraShiftIds }, shift: { companyId: params.companyId } }] }
        : { shift: { companyId: params.companyId, date: { gte: start, lt: end } } }),
    },
    include: {
      shift: {
        include: {
          allowances: { include: { allowance: { select: { name: true, isDeduction: true } } }, orderBy: { createdAt: "asc" } },
          companyRelationship: { select: { proxyName: true, clientCompany: { select: { name: true } } } },
        },
      },
    },
  });
  // 勤務に付けた「給料から引くもの」（食堂の利用など）。給料明細の控除に入れる（勤務の行・スタッフの請求書には入れない）
  const deductionUses = reports
    .filter((r) => !params.excludedShiftIds?.has(r.shiftId))
    .flatMap((r) => r.shift.allowances.filter((a) => a.allowance.isDeduction).map((a) => ({ allowanceId: a.allowanceId, name: a.allowance.name, amount: a.amount })));

  const contracts = await contractsWithWageVersions(params.companyId, params.staffUserId);
  if (contracts.length === 0) return { lines: [], unresolved: [], hasContract: false, deductionUses };
  // 時給の時間の丸め（会社の設定。1日の実働を丸める）
  const companyRounding = await prisma.company.findUnique({
    where: { id: params.companyId },
    select: { hourlyRoundingMinutes: true, hourlyRoundingMode: true },
  });
  const rounding = normalizeRounding(companyRounding?.hourlyRoundingMinutes, companyRounding?.hourlyRoundingMode);
  const clientRoundingCache = new Map<string, TimeRounding>();
  // キャンセルになった勤務のキャンセル補償（雇用契約の単価に関係なく、決めた額を払う）
  const cancelPayLines = params.includeCancelPay ? await computeCancelPayLines({ ...params, start, end }) : [];
  const taskRates = await prisma.staffTaskRate.findMany({
    where: { companyId: params.companyId, staffUserId: params.staffUserId },
    include: { versions: true },
  });
  const taskRateRowsByName = new Map<string, typeof taskRates>();
  for (const r of taskRates) {
    const list = taskRateRowsByName.get(r.taskName) ?? [];
    list.push(r);
    taskRateRowsByName.set(r.taskName, list);
  }

  const unresolved: UnresolvedSalaryShift[] = [];
  const lines: ComputedWorkLine[] = [];
  for (const r of reports) {
    if (params.excludedShiftIds?.has(r.shiftId)) continue;
    const workedHours = Math.round((r.computedMinutes / 60) * 100) / 100;
    if (workedHours <= 0) continue;
    // 勤務に付けた手当（帯同手当・チップなど）。単価が決まらない・月給の勤務でも手当は払う
    for (const a of r.shift.allowances) {
      if (a.allowance.isDeduction) continue;
      lines.push({
        shiftId: r.shiftId,
        kind: "ALLOWANCE",
        description: `${r.shift.date.toISOString().slice(0, 10)} ${a.allowance.name}`,
        hours: 1,
        rate: a.amount,
        amount: a.amount,
      });
    }
    // 業務報告の時点で業務内容が選び直されていればそちらを優先し（提出時点
    // で確定）、無ければシフト作成時の予定（shift.taskName）を使う。
    const effectiveTaskName = r.taskName ?? r.shift.taskName;
    // その業務内容・その勤務先に、シフトの日付時点で有効なスタッフ個別の
    // 単価があればそれを使い（その勤務先で入れた単価だけ。社内の勤務は社内の単価）、
    // 無ければ雇用契約の基本単価（こちらもシフトの日付時点で
    // 有効だった契約・バージョン）にフォールバックする。
    const candidateRows = effectiveTaskName ? taskRateRowsByName.get(effectiveTaskName) : undefined;
    const matchedRow = candidateRows ? pickStaffTaskRate(candidateRows, r.shift.companyRelationshipId) : null;
    const baseContract = pickContractForDate(contracts, r.shift.date);
    const baseWageVersion = baseContract ? resolveContractWageVersion(baseContract.wageVersions, r.shift.date) : null;
    // 土曜・日曜・祝日の勤務は、土日祝の単価が設定されていればそちらを使う
    // （雇用契約の基本給には土日祝の区別は無い）。「基本給と同じ」の単価は、その日の基本給を使う
    const matchedWage = matchedRow
      ? matchedRow.followsBaseWage
        ? baseContract && baseWageVersion
          ? { wageType: baseContract.template.wageType, amount: baseWageVersion.wageAmount, isHolidayRate: false }
          : null
        : resolveRateVersion(matchedRow.versions, r.shift.date, {
            weekendOrHoliday: isWeekendOrHoliday(r.shift.date.toISOString().slice(0, 10)),
          })
      : null;
    if (!matchedWage && !baseWageVersion) continue;
    // 業務内容は指定されているのに、その業務内容専用のスタッフ単価が
    // 無くて基本給にフォールバックしたケースは、単価の設定漏れの可能性が
    // あるため警告対象として記録する（計算自体は基本給で続行する）。
    // ただし、その業務内容名が雇用契約自体の業務内容（jobDescription）と
    // 一致する場合は「設定漏れ」ではなく基本給がまさにその業務のために
    // 定められたものなので、警告は出さない。
    const isBaseContractTask = effectiveTaskName != null && effectiveTaskName === baseContract?.template.jobDescription;
    // 個別単価を「終了」にしている場合も、意図して基本給に戻したので警告しない
    const rateEnded = matchedRow ? isRateEndedAt(matchedRow.versions, r.shift.date) : false;
    // 依頼主の現場の勤務は、雇用契約の業務内容と同じ名前でも「基本給と同じでいいか」を必ず聞く
    const asked = Boolean(r.shift.companyRelationshipId) || !isBaseContractTask;
    // 月給の人は勤務ごとには払わないので、単価を聞かない
    const baseIsMonthly = baseContract?.template.wageType === "MONTHLY";
    if (!matchedWage && baseWageVersion && effectiveTaskName && asked && !rateEnded && !baseIsMonthly) {
      const firstFrom = matchedRow ? firstPricedEffectiveFrom(matchedRow.versions) : null;
      unresolved.push({
        shiftId: r.shiftId,
        workReportId: r.id,
        date: r.shift.date.toISOString().slice(0, 10),
        taskName: effectiveTaskName,
        source: r.taskName ? "workReport" : "shift",
        companyRelationshipId: r.shift.companyRelationshipId,
        rateId: matchedRow?.id ?? null,
        rateStartsFrom: firstFrom && firstFrom > r.shift.date ? firstFrom.toISOString().slice(0, 10) : null,
        workplaceName: r.shift.companyRelationship
          ? (r.shift.companyRelationship.clientCompany?.name ?? r.shift.companyRelationship.proxyName ?? "依頼主")
          : "社内",
      });
    }
    const wage = matchedWage ?? {
      wageType: baseContract!.template.wageType,
      amount: baseWageVersion!.wageAmount,
      isHolidayRate: false,
    };
    // 月給は日々のシフト単位では自動計上しない（固定給のため、必要なら
    // 手動でカスタム行を追加する）。時給/日給のみ自動生成する。
    if (wage.wageType === "MONTHLY") continue;
    // 日給は「1シフト＝1日分」として単価をそのまま計上する（実働時間で
    // 掛け算しない）。時給*時間との整合を保つため hours*rate=amount の形は
    // 崩さず、日給の場合は hours=1 として扱う。
    const isHourly = wage.wageType === "HOURLY";
    // 丸め：スタッフの単価で決めた丸め（個別／依頼主の同じ業務内容と同じ）、無ければ会社の設定
    let lineRounding = rounding;
    if (matchedWage && matchedRow) {
      if (matchedRow.roundingSource === "CUSTOM" && matchedRow.roundingMinutes != null) {
        lineRounding = normalizeRounding(matchedRow.roundingMinutes, matchedRow.roundingMode);
      } else if (matchedRow.roundingSource === "CLIENT" && r.shift.companyRelationshipId) {
        const key = `${r.shift.companyRelationshipId}\u0000${effectiveTaskName ?? ""}`;
        if (!clientRoundingCache.has(key)) {
          clientRoundingCache.set(key, await clientTaskRounding(params.companyId, r.shift.companyRelationshipId, effectiveTaskName));
        }
        lineRounding = clientRoundingCache.get(key)!;
      }
    }
    const roundedMinutes = roundWorkedMinutes(r.computedMinutes, lineRounding);
    // 残業：スタッフの単価に「残業あり」があれば、超えた分を別の行にする（基本給のままの勤務には付けない）
    const otRule = matchedWage && matchedRow ? overtimeRuleFrom(matchedRow) : null;
    const otHours = otRule ? overtimeHours(otRule, roundedMinutes) : 0;
    const baseMinutes = otHours > 0 && otRule ? otRule.afterMinutes : roundedMinutes;
    const lineHours = isHourly ? Math.round((baseMinutes / 60) * 100) / 100 : 1;
    const rate = wage.amount;
    const taskLabel = `${effectiveTaskName ? `（${effectiveTaskName}）` : ""}${wage.isHolidayRate ? "（土日祝）" : ""}`;
    const dateStr = r.shift.date.toISOString().slice(0, 10);
    lines.push({
      shiftId: r.shiftId,
      description: `${dateStr} 勤務${taskLabel}${isHourly ? "" : "（日給）"}`,
      hours: lineHours,
      rate,
      amount: Math.round(lineHours * rate),
    });
    if (otRule && otHours > 0) {
      const otRate = overtimeHourlyRate(otRule, isHourly ? "HOURLY" : "DAILY", rate);
      lines.push({
        shiftId: r.shiftId,
        kind: "OVERTIME",
        description: `${dateStr} 残業${taskLabel}`,
        hours: otHours,
        rate: otRate,
        amount: Math.round(otHours * otRate),
      });
    }
  }
  return { lines: [...lines, ...cancelPayLines], unresolved, hasContract: true, deductionUses };
}

// 給料明細に勤務が入らない理由（雇用契約まわり）。理由がわからないまま0円にならないよう、明細の上に案内を出す。
// none＝雇用契約書がない／pending＝同意待ちの契約しかない／before_start＝契約の開始日より前の勤務がある／
// after_end＝契約が終わった後の勤務がある／monthly_ended＝月の途中で終わった月給の契約（満額で入れているので日割りを確かめてもらう）
export type SalaryContractNotice =
  | { kind: "none" }
  | { kind: "pending" }
  | { kind: "before_start"; contractId: string; contractStart: string; firstDate: string; lastDate: string; count: number }
  | { kind: "after_end"; contractId: string; contractEnd: string; firstDate: string; lastDate: string; count: number }
  | { kind: "monthly_ended"; contractEnd: string };

export async function salaryContractNotice(params: { companyId: string; staffUserId: string; targetMonth: string }): Promise<SalaryContractNotice | null> {
  const { start, end } = await payrollPeriod(params.companyId, params.targetMonth);
  const reports = await prisma.workReport.findMany({
    where: {
      staffUserId: params.staffUserId,
      outcome: "WORKED",
      approvalStatus: "APPROVED",
      computedMinutes: { gt: 0 },
      shift: { companyId: params.companyId, date: { gte: start, lt: end } },
    },
    select: { shiftId: true, shift: { select: { date: true } } },
  });
  const usable = await contractsWithWageVersions(params.companyId, params.staffUserId);
  const ymd = (d: Date) => d.toISOString().slice(0, 10);
  // 月の途中で終わった月給の契約
  const picked = pickContractForPeriod(usable, { start, end });
  const monthlyEnded: SalaryContractNotice | null =
    picked?.endedAt && picked.contract.template.wageType === "MONTHLY" ? { kind: "monthly_ended", contractEnd: ymd(picked.endedAt) } : null;
  if (reports.length === 0) return monthlyEnded;
  if (usable.length === 0) {
    const any = await prisma.staffContract.count({ where: { staffUserId: params.staffUserId, template: { companyId: params.companyId } } });
    return any > 0 ? { kind: "pending" } : { kind: "none" };
  }
  // いちばん早く始まる契約より前の勤務（その契約の開始日を、いちばん早い勤務の日に直せば入る）
  const startOf = (c: ContractWithWageVersions) => c.contractStartDate ?? c.template.contractStartDate;
  const earliest = usable.reduce((a, b) => (startOf(b) < startOf(a) ? b : a));
  const earliestStart = startOf(earliest);
  const before = reports.map((r) => r.shift.date).filter((d) => d < earliestStart && !pickContractForDate(usable, d));
  if (before.length === 0) return (await workAfterContractEnd(params, usable, reports)) ?? monthlyEnded;
  before.sort((a, b) => a.getTime() - b.getTime());
  return {
    kind: "before_start",
    contractId: earliest.id,
    contractStart: ymd(earliestStart),
    firstDate: ymd(before[0]),
    lastDate: ymd(before[before.length - 1]),
    count: before.length,
  };
}

// 契約が終わった後（次の契約が始まる前も含む）の勤務のうち、給料に入っていないもの。業務内容の単価で計算できている勤務は数えない
async function workAfterContractEnd(
  params: { companyId: string; staffUserId: string; targetMonth: string },
  usable: ContractWithWageVersions[],
  reports: { shiftId: string; shift: { date: Date } }[],
): Promise<SalaryContractNotice | null> {
  const endOf = (c: ContractWithWageVersions) => c.contractEndDate ?? c.template.contractEndDate;
  const uncovered = reports.filter((r) => !pickContractForDate(usable, r.shift.date));
  if (uncovered.length === 0) return null;
  const { lines } = await computeApprovedWorkLines(params);
  const paid = new Set(lines.filter(isShiftWorkLine).map((l) => l.shiftId));
  // 勤務ごとに、その直前に終わった契約を探す
  const missing = uncovered
    .filter((r) => !paid.has(r.shiftId))
    .map((r) => {
      let contract: ContractWithWageVersions | null = null;
      for (const c of usable) {
        const end = endOf(c);
        if (end && end < r.shift.date && (!contract || end > endOf(contract)!)) contract = c;
      }
      return { date: r.shift.date, contract };
    })
    .filter((m): m is { date: Date; contract: ContractWithWageVersions } => m.contract !== null)
    .sort((a, b) => a.date.getTime() - b.date.getTime());
  if (missing.length === 0) return null;
  const { contract } = missing[0];
  const dates = missing.filter((m) => m.contract.id === contract.id).map((m) => m.date.toISOString().slice(0, 10));
  return {
    kind: "after_end",
    contractId: contract.id,
    contractEnd: endOf(contract)!.toISOString().slice(0, 10),
    firstDate: dates[0],
    lastDate: dates[dates.length - 1],
    count: dates.length,
  };
}

// 雇用契約の終了日を後ろにずらす（実際に最後に働いた日に合わせる）。次の契約が始まっている期間までは伸ばさない
export async function moveContractEndLater(contractId: string, newEnd: Date) {
  const contract = await prisma.staffContract.findUniqueOrThrow({ where: { id: contractId }, include: { template: true } });
  const currentEnd = contract.contractEndDate ?? contract.template.contractEndDate;
  if (!currentEnd || newEnd <= currentEnd) throw new Error("not_later");
  const others = await contractsWithWageVersions(contract.template.companyId, contract.staffUserId);
  const overlaps = others.some((c) => {
    const start = c.contractStartDate ?? c.template.contractStartDate;
    return c.id !== contract.id && start > currentEnd && start <= newEnd;
  });
  if (overlaps) throw new Error("overlaps_next_contract");
  await prisma.staffContract.update({ where: { id: contract.id }, data: { contractEndDate: newEnd } });
}

// 雇用契約の開始日を前にずらす（実際に働き始めた日に合わせる）。最初の基本給の開始日も一緒にずらす
// （基本給の開始日が契約の開始日のままだと、ずらした期間の基本給が決まらないため）
export async function moveContractStartEarlier(contractId: string, newStart: Date) {
  const contract = await prisma.staffContract.findUniqueOrThrow({ where: { id: contractId }, include: { template: true, wageVersions: true } });
  const currentStart = contract.contractStartDate ?? contract.template.contractStartDate;
  if (newStart >= currentStart) throw new Error("not_earlier");
  const firstWageFrom = contract.wageVersions.reduce<Date | null>((a, v) => (!a || v.effectiveFrom < a ? v.effectiveFrom : a), null);
  await prisma.$transaction(async (tx) => {
    await tx.staffContract.update({ where: { id: contract.id }, data: { contractStartDate: newStart } });
    // 同じ開始日で金額を入れ直したものもあるので、その日のものは全部ずらす
    if (firstWageFrom && firstWageFrom > newStart) {
      await tx.staffContractWageVersion.updateMany({ where: { staffContractId: contract.id, effectiveFrom: firstWageFrom }, data: { effectiveFrom: newStart } });
    }
  });
  await syncProvisionalHireDate(contract.template.companyId, contract.staffUserId);
  return contract;
}

type AutoSlipRef = { id: string; companyId: string; staffUserId: string; targetMonth: string; sequence: number; periodEnd: string | null; includedShiftIds: unknown; excludedShiftIds: unknown; excludedLineKeys: unknown };

// 承認済みの勤務と今の単価から、この明細に入る行を計算する（保存はしない）
async function computeSlipAutoLines(slip: AutoSlipRef) {
  const manuallyExcludedShiftIds = new Set((slip.excludedShiftIds as string[]) ?? []);
  const excludedKeys = excludedKeysOf(slip.excludedLineKeys);
  // 業務委託のスタッフが請求書（確認待ち・承認済み）に入れた勤務は、支払明細には載せない（二重に払わないため）
  const invoiced = await staffInvoicedLineShiftIds(slip.companyId, slip.staffUserId);
  // 週払い：同じ月のほかの明細に入れた勤務は入れない。この明細の「◯日まで」より後の勤務は次の明細へ
  const otherSlips = await otherSlipsShiftIds(slip);
  // ほかの月の、発行済みの明細に入れた勤務（前の月の分を入れた等）も入れない
  const slipped = await slippedShiftIds(slip.companyId, slip.staffUserId, slip.id);
  const range = await salarySlipRange(slip);
  const { lines, unresolved, hasContract, deductionUses } = await computeApprovedWorkLines({
    companyId: slip.companyId,
    staffUserId: slip.staffUserId,
    targetMonth: slip.targetMonth,
    excludedShiftIds: new Set([...manuallyExcludedShiftIds, ...invoiced.work, ...otherSlips, ...slipped.work]),
    excludedCancelPayShiftIds: new Set([...invoiced.cancelPay, ...otherSlips, ...slipped.cancelPay]),
    includeCancelPay: true,
    range: { start: range.period.start, end: range.end },
    extraShiftIds: stringList(slip.includedShiftIds),
  });
  return { lines, unresolved, hasContract, deductionUses, excludedKeys, invoiced, otherSlips, range };
}

// その月の雇用契約が月給なら、その額（月の途中で終わった時も満額で入れ、日割りは手で直してもらう）
async function monthlyWageForSlip(slip: { companyId: string; staffUserId: string; targetMonth: string }) {
  const period = await payrollPeriod(slip.companyId, slip.targetMonth);
  const picked = pickContractForPeriod(await contractsWithWageVersions(slip.companyId, slip.staffUserId), period);
  const wage = picked ? resolveContractWageVersion(picked.contract.wageVersions, picked.date) : null;
  return picked?.contract.template.wageType === "MONTHLY" && wage && wage.wageAmount > 0 ? { amount: wage.wageAmount } : null;
}

// 稼働支給額 always recalculates fresh from that month's approved shifts —
// unfinalized months regenerate their SHIFT lines each time this runs, but
// CUSTOM lines and deductions/leave settings are left untouched.
export async function regenerateShiftLines(params: { companyId: string; staffUserId: string; targetMonth: string; sequence?: number }) {
  const slip = await prisma.salarySlip.findUniqueOrThrow({
    where: {
      companyId_staffUserId_targetMonth_sequence: {
        companyId: params.companyId,
        staffUserId: params.staffUserId,
        targetMonth: params.targetMonth,
        sequence: params.sequence ?? 1,
      },
    },
    include: { _count: { select: { issues: true } }, staffInvoice: { select: { lastIssued: true } } },
  });
  if (slip.status !== "DRAFT") return { slip, unresolved: [] as UnresolvedSalaryShift[], invoicedCount: 0 };
  // 一度でも発行された明細を「内容を修正する」で下書きに戻した場合は、
  // SHIFT行の自動再生成をスキップする。ここでスキップしないと、発行後に
  // 登録された遡及の単価変更（過去日付でeffectiveFromを持つ単価改定等）
  // によって、発行済み金額と食い違う金額へ警告も無く黙って変わって
  // しまう。まだ一度も発行していない下書きだけ、これまで通りシフト実績
  // から毎回フレッシュに再生成する。
  if (slip._count.issues > 0) return { slip, unresolved: [] as UnresolvedSalaryShift[], invoicedCount: 0 };

  const { lines, unresolved, hasContract, deductionUses, excludedKeys, invoiced, otherSlips, range } = await computeSlipAutoLines(slip);
  // スタッフが請求書として発行した後に直している明細：発行した行の金額は勝手に変えず、
  // 後から承認した勤務など、まだどこにも入っていない勤務の行だけを足す
  if (slip.staffInvoice?.lastIssued) {
    const added = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "SalarySlip" WHERE id = ${slip.id} FOR UPDATE`;
      const present = new Set((await tx.salarySlipLine.findMany({ where: { salarySlipId: slip.id, shiftId: { not: null } }, select: { shiftId: true } })).map((l) => l.shiftId));
      const fresh = lines.filter((l) => l.shiftId && !present.has(l.shiftId) && (isShiftWorkLine(l) || isAutoExtraLine(l)) && (!isAutoExtraLine(l) || l.kind === "CANCEL_PAY" || !excludedKeys.has(extraLineKey(l))));
      for (const l of fresh) {
        await tx.salarySlipLine.create({
          data: { salarySlipId: slip.id, shiftId: l.shiftId, kind: l.kind ?? "SHIFT", description: l.description, hours: l.hours, rate: l.rate, amount: l.amount },
        });
      }
      return new Set(fresh.map((l) => l.shiftId));
    });
    return { slip, unresolved: unresolved.filter((u) => added.has(u.shiftId)), invoicedCount: 0 };
  }
  // 食堂の利用など、勤務に付けた「給料から引くもの」を控除に入れ直す
  const currentDeductions = (slip.deductions as DeductionItem[]) ?? [];
  const nextDeductions = mergeAutoDeductions(
    currentDeductions,
    autoDeductionItems(deductionUses).filter((d) => ![...excludedKeys].some((k) => k.startsWith(`${autoDeductionKey(d.id)}|`))),
  );
  if (JSON.stringify(nextDeductions) !== JSON.stringify(currentDeductions)) {
    await prisma.salarySlip.update({ where: { id: slip.id }, data: { deductions: nextDeductions as never } });
  }
  const period = await payrollPeriod(params.companyId, params.targetMonth);
  const monthlyWage = hasContract ? await monthlyWageForSlip(slip) : null;
  // スタッフが自分で出した請求書に入っている勤務（支払明細から作った請求書の分は、ほかの明細に入っているので数えない）
  const ownInvoiced = [...invoiced.work].filter((id) => !otherSlips.has(id));
  const invoicedCount =
    ownInvoiced.length > 0
      ? await prisma.workReport.count({
          where: {
            staffUserId: params.staffUserId,
            outcome: "WORKED",
            approvalStatus: "APPROVED",
            shiftId: { in: ownInvoiced },
            shift: { companyId: params.companyId, date: { gte: period.start, lt: range.end } },
          },
        })
      : 0;

  await prisma.$transaction(async (tx) => {
    // 同じ明細の作り直しが同時に走ると（画面を開くのと再読み込みが重なった時など）、
    // 消してから作り直す手当の行が二重にできてしまう。明細ごとに1つずつ順番に作り直す
    await tx.$queryRaw`SELECT id FROM "SalarySlip" WHERE id = ${slip.id} FOR UPDATE`;
    // 雇用契約が無いスタッフは自動計上できない。
    if (!hasContract) {
      await tx.salarySlipLine.deleteMany({ where: { salarySlipId: slip.id, kind: { in: ["SHIFT", "ALLOWANCE", "CANCEL_PAY", "OVERTIME"] } } });
      return;
    }

    // 手当・キャンセル補償の行は手で直せないので、毎回作り直す
    await tx.salarySlipLine.deleteMany({ where: { salarySlipId: slip.id, kind: { in: ["ALLOWANCE", "CANCEL_PAY", "OVERTIME"] } } });
    for (const line of lines.filter(isAutoExtraLine).filter((l) => l.kind === "CANCEL_PAY" || !excludedKeys.has(extraLineKey(l)))) {
      await tx.salarySlipLine.create({
        data: {
          salarySlipId: slip.id,
          shiftId: line.shiftId,
          kind: line.kind!,
          description: line.description,
          hours: line.hours,
          rate: line.rate,
          amount: line.amount,
        },
      });
    }

    // 管理者が単価/時間を手動で直したSHIFT行（isManuallyEdited）は上書き
    // しない — 以前は毎回全削除してから作り直していたため、手動編集が
    // 保存直後の再描画で消えてしまっていた。まだ手を付けていない自動生成
    // のままの行は、単価未設定の解消などを反映するため従来通り毎回
    // 削除して作り直す。
    const existingLines = await tx.salarySlipLine.findMany({
      where: { salarySlipId: slip.id, kind: "SHIFT" },
      select: { shiftId: true, isManuallyEdited: true },
    });
    const manuallyEditedShiftIds = new Set(existingLines.filter((l) => l.isManuallyEdited).map((l) => l.shiftId));
    const autoShiftIds = new Set(existingLines.filter((l) => !l.isManuallyEdited).map((l) => l.shiftId));
    const validShiftIds = new Set<string>();

    for (const line of lines.filter(isShiftWorkLine)) {
      validShiftIds.add(line.shiftId);
      if (manuallyEditedShiftIds.has(line.shiftId)) continue;
      if (autoShiftIds.has(line.shiftId)) {
        await tx.salarySlipLine.deleteMany({ where: { salarySlipId: slip.id, shiftId: line.shiftId, kind: "SHIFT" } });
      }
      await tx.salarySlipLine.create({
        data: {
          salarySlipId: slip.id,
          shiftId: line.shiftId,
          kind: "SHIFT",
          description: line.description,
          hours: line.hours,
          rate: line.rate,
          amount: line.amount,
        },
      });
    }

    // 対象月の承認済み実績と対応しなくなったSHIFT行（業務報告の承認が
    // 取り消された等）だけを削除する。まだ有効な行（＝手動編集済みかも
    // しれない既存行）はここでは触らない。
    await tx.salarySlipLine.deleteMany({
      where: { salarySlipId: slip.id, kind: "SHIFT", shiftId: { notIn: Array.from(validShiftIds) } },
    });

    // 月給の人：その月の月給の行を自動で入れる（勤務ごとには払わない）。✕で外した月は入れない。
    // 手で直した行はそのまま。手で入れた「月給」「基本給」の行（金額あり）があれば二重にしない
    const autoLine = await tx.salarySlipLine.findFirst({ where: { salarySlipId: slip.id, autoKey: MONTHLY_SALARY_KEY } });
    // 月給は1枚目の明細にだけ入れる
    const monthly = excludedKeys.has(MONTHLY_SALARY_KEY) || slip.sequence > 1 ? null : monthlyWage;
    if (!monthly) {
      if (autoLine) await tx.salarySlipLine.delete({ where: { id: autoLine.id } });
    } else if (autoLine) {
      if (!autoLine.isManuallyEdited && autoLine.rate !== monthly.amount) {
        await renameLineOrderKey(tx, slip.id, salarySlipPdfLineKey(autoLine), salarySlipPdfLineKey({ description: autoLine.description, rate: monthly.amount }));
        await tx.salarySlipLine.update({ where: { id: autoLine.id }, data: { hours: 1, rate: monthly.amount, amount: monthly.amount } });
      }
    } else {
      const manual = await tx.salarySlipLine.findMany({ where: { salarySlipId: slip.id, kind: "CUSTOM", autoKey: null } });
      const isSalaryName = (d: string) => MANUAL_MONTHLY_LINE.test(d);
      if (!manual.some((l) => isSalaryName(l.description) && l.amount !== 0)) {
        // 前の月から0円で引き継いだ「月給」の行は、自動の行に置き換える
        const zeroIds = manual.filter((l) => isSalaryName(l.description) && l.amount === 0).map((l) => l.id);
        if (zeroIds.length) await tx.salarySlipLine.deleteMany({ where: { id: { in: zeroIds } } });
        await tx.salarySlipLine.create({
          data: {
            salarySlipId: slip.id,
            kind: "CUSTOM",
            autoKey: MONTHLY_SALARY_KEY,
            description: "月給",
            hours: 1,
            rate: monthly.amount,
            amount: monthly.amount,
            sortOrder: -1,
          },
        });
      }
    }
  });

  // 「基本給と同じ」にした勤務先×業務内容は単価の行があるので、ここには出てこない
  return { slip, unresolved, invoicedCount };
}

// 発行した後に直している明細で、今の単価・業務報告で計算し直すと金額・業務内容が変わるもの。
// 勝手には変えず、画面に「9,600円 → 12,000円」と出して、押したものだけ直す
export type SlipRecalcItem = {
  key: string; // 勤務は shiftId、ほかは "MONTHLY" / "DEDUCTIONS"
  date: string | null;
  label: string;
  // 行が無い時は null
  before: number | null;
  after: number | null;
  // 「8 × 1,200円 → 9 × 1,200円」（勤務の行だけ）
  detail: string | null;
  // 手で直した行（まとめて直す時は触らない）
  manual: boolean;
};

async function slipRecalc(salarySlipId: string) {
  const slip = await prisma.salarySlip.findUniqueOrThrow({
    where: { id: salarySlipId },
    include: { lines: true, _count: { select: { issues: true } }, staffInvoice: { select: { lastIssued: true } } },
  });
  const none = { slip, items: [] as SlipRecalcItem[], freshByShift: new Map<string, ComputedWorkLine[]>(), monthly: null, deductions: [] as DeductionItem[] };
  if (slip.status !== "DRAFT" || (slip._count.issues === 0 && !slip.staffInvoice?.lastIssued)) return none;
  const auto = await computeSlipAutoLines(slip);
  if (!auto.hasContract) return none;
  const items: SlipRecalcItem[] = [];

  const freshByShift = new Map<string, ComputedWorkLine[]>();
  for (const l of auto.lines) {
    if (!l.shiftId || (isAutoExtraLine(l) && l.kind !== "CANCEL_PAY" && auto.excludedKeys.has(extraLineKey(l)))) continue;
    freshByShift.set(l.shiftId, [...(freshByShift.get(l.shiftId) ?? []), l]);
  }
  const currentByShift = new Map<string, typeof slip.lines>();
  for (const l of slip.lines) if (l.shiftId) currentByShift.set(l.shiftId, [...(currentByShift.get(l.shiftId) ?? []), l]);
  type Row = { kind?: string | null; description: string; hours: number; rate: number; amount: number };
  // 業務内容だけ変わった勤務（12,000円のまま「キャディ」→「作業」など）も見つける
  // 土日祝の単価の行は「作業）（土日祝」と取れるので「作業・土日祝」と読みやすくする
  const taskOf = (l: Row) => (parseAutoShiftDescription(l.description).taskName ?? "勤務").replace("）（", "・");
  const nameOf = (l: Row) => (l.kind === "ALLOWANCE" ? l.description : !l.kind || l.kind === "SHIFT" ? taskOf(l) : "");
  const key = (rows: Row[]) =>
    rows
      .map((l) => `${l.kind ?? "SHIFT"}|${nameOf(l)}|${l.hours.toFixed(2)}|${l.rate}|${l.amount}`)
      .sort()
      .join("\n");
  const sum = (rows: Row[]) => rows.reduce((n, l) => n + l.amount, 0);
  const work = (rows: Row[]) => rows.find((l) => !l.kind || l.kind === "SHIFT");
  const text = (l: Row) => `${Math.round(l.hours * 100) / 100} × ${l.rate.toLocaleString()}円`;
  for (const shiftId of new Set([...currentByShift.keys(), ...freshByShift.keys()])) {
    const before = currentByShift.get(shiftId) ?? [];
    const after = freshByShift.get(shiftId) ?? [];
    if (key(before) === key(after)) continue;
    const shown = work(after) ?? work(before) ?? after[0] ?? before[0];
    const [b, a] = [work(before), work(after)];
    items.push({
      key: shiftId,
      date: shown.description.slice(0, 10),
      label: b && a && taskOf(b) !== taskOf(a) ? `${taskOf(b)} → ${taskOf(a)}` : shown.description.slice(11),
      before: before.length ? sum(before) : null,
      after: after.length ? sum(after) : null,
      detail: b && a && text(b) !== text(a) ? `${text(b)} → ${text(a)}` : null,
      manual: before.some((l) => l.isManuallyEdited),
    });
  }
  items.sort((x, y) => x.date!.localeCompare(y.date!));

  const monthlyLine = slip.lines.find((l) => l.autoKey === MONTHLY_SALARY_KEY);
  const wage = monthlyLine ? await monthlyWageForSlip(slip) : null;
  const monthly = monthlyLine && wage && wage.amount !== monthlyLine.amount ? { line: monthlyLine, amount: wage.amount } : null;
  if (monthly) items.unshift({ key: "MONTHLY", date: null, label: "月給", before: monthly.line.amount, after: monthly.amount, detail: null, manual: monthly.line.isManuallyEdited });

  // 勤務から入る控除（食堂の利用など）
  const current = (slip.deductions as DeductionItem[]) ?? [];
  const autoNow = autoDeductionItems(auto.deductionUses).filter((d) => ![...auto.excludedKeys].some((k) => k.startsWith(`${autoDeductionKey(d.id)}|`)));
  const before = current.filter((d) => d.auto);
  const sig = (list: DeductionItem[]) => list.map((d) => `${d.label}|${d.amount}`).sort().join("\n");
  if (sig(before) !== sig(autoNow)) {
    const total = (list: DeductionItem[]) => (list.length ? -list.reduce((n, d) => n + d.amount, 0) : null);
    items.push({ key: "DEDUCTIONS", date: null, label: `控除（${[...new Set([...before, ...autoNow].map((d) => d.label))].join("・")}）`, before: total(before), after: total(autoNow), detail: null, manual: false });
  }
  return { slip, items, freshByShift, monthly, deductions: mergeAutoDeductions(current, autoNow) };
}

export async function listSlipRecalc(salarySlipId: string) {
  return (await slipRecalc(salarySlipId)).items;
}

// 選んだものだけ、今の計算に直す
export async function applySlipRecalc(salarySlipId: string, keys: string[]) {
  const { slip, items, freshByShift, monthly, deductions } = await slipRecalc(salarySlipId);
  const targets = items.filter((i) => keys.includes(i.key));
  if (targets.length === 0) return;
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "SalarySlip" WHERE id = ${slip.id} FOR UPDATE`;
    if ((await tx.salarySlip.findUniqueOrThrow({ where: { id: slip.id }, select: { status: true } })).status !== "DRAFT") throw new Error("not_draft");
    for (const { key } of targets) {
      if (key === "MONTHLY" && monthly) {
        await renameLineOrderKey(tx, slip.id, salarySlipPdfLineKey(monthly.line), salarySlipPdfLineKey({ description: monthly.line.description, rate: monthly.amount }));
        await tx.salarySlipLine.updateMany({ where: { id: monthly.line.id }, data: { hours: 1, rate: monthly.amount, amount: monthly.amount, isManuallyEdited: false } });
      } else if (key === "DEDUCTIONS") {
        await tx.salarySlip.update({ where: { id: slip.id }, data: { deductions: deductions as never } });
      } else {
        await tx.salarySlipLine.deleteMany({ where: { salarySlipId: slip.id, shiftId: key } });
        await tx.salarySlipLine.createMany({
          data: (freshByShift.get(key) ?? []).map((l) => ({
            salarySlipId: slip.id,
            shiftId: key,
            kind: l.kind ?? ("SHIFT" as const),
            description: l.description,
            hours: l.hours,
            rate: l.rate,
            amount: l.amount,
          })),
        });
      }
    }
  });
}

// 単価未設定の案内の「基本給のままでいい（次から聞かない）」：このスタッフのこの業務内容は基本給で計算すると覚える
export async function setFollowsBaseWage(params: {
  companyId: string;
  staffUserId: string;
  items: { taskName: string; companyRelationshipId: string | null }[];
}) {
  for (const it of params.items) {
    const taskName = String(it.taskName ?? "").trim();
    if (!taskName) continue;
    const companyRelationshipId = it.companyRelationshipId || null;
    const existing = await prisma.staffTaskRate.findFirst({
      where: { companyId: params.companyId, staffUserId: params.staffUserId, taskName, companyRelationshipId },
    });
    if (existing) {
      await prisma.staffTaskRate.update({ where: { id: existing.id }, data: { followsBaseWage: true } });
    } else {
      await prisma.staffTaskRate.create({
        data: { companyId: params.companyId, staffUserId: params.staffUserId, taskName, companyRelationshipId, followsBaseWage: true },
      });
    }
  }
}

// 業務委託のスタッフが請求書に入れた勤務（提出済み・承認済み。差し戻されたら外れる）。
// 請求書どうしの二重請求と、支払明細との二重払いを防ぐのに使う
// 勤務の行とキャンセル補償の行は別に数える（勤務を請求したあとでキャンセル補償を決めた時も、次の請求書・明細に出るように）
export async function staffInvoicedLineShiftIds(companyId: string, staffUserId: string, excludeInvoiceId: string | null = null, db: Prisma.TransactionClient = prisma) {
  const rows = await db.staffInvoice.findMany({
    where: {
      companyId,
      staffUserId,
      status: { in: ["SUBMITTED", "APPROVED", "REQUESTED"] },
      ...(excludeInvoiceId ? { id: { not: excludeInvoiceId } } : {}),
    },
    select: { workLines: true },
  });
  const work = new Set<string>();
  const cancelPay = new Set<string>();
  for (const r of rows) {
    for (const l of (Array.isArray(r.workLines) ? r.workLines : []) as { shiftId?: string; kind?: string }[]) {
      if (!l?.shiftId) continue;
      if (l.kind === "CANCEL_PAY") cancelPay.add(l.shiftId);
      else work.add(l.shiftId);
    }
  }
  return { work, cancelPay };
}

// 発行した・確認を依頼した支払明細（修正中のものも）に入っている勤務。exceptSlipIdは、その明細だけ除く
export async function slippedShiftIds(companyId: string, staffUserId: string, exceptSlipId: string | null = null, db: Prisma.TransactionClient = prisma) {
  const lines = await db.salarySlipLine.findMany({
    where: {
      shiftId: { not: null },
      salarySlip: {
        companyId,
        staffUserId,
        ...(exceptSlipId ? { id: { not: exceptSlipId } } : {}),
        OR: [{ status: { not: "DRAFT" } }, { issues: { some: {} } }, { staffInvoice: { isNot: null } }],
      },
    },
    select: { shiftId: true, kind: true },
  });
  const work = new Set<string>();
  const cancelPay = new Set<string>();
  for (const l of lines) (l.kind === "CANCEL_PAY" ? cancelPay : work).add(l.shiftId!);
  return { work, cancelPay };
}

// 同じ人への支払いの書類を1つずつ確定する（2つの画面からほぼ同時に出した時も、同じ勤務が両方に入らないように）
export async function lockPayDocuments(tx: Prisma.TransactionClient, companyId: string, staffUserId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"pay:" + companyId + ":" + staffUserId}))`;
}

type PaySlipRef = { id: string; companyId: string; staffUserId: string };
type PayLine = { shiftId?: string | null; kind?: string | null };

async function linesPaidElsewhere<T extends PayLine>(db: Prisma.TransactionClient, slip: PaySlipRef, lines: T[]): Promise<T[]> {
  const own = await db.staffInvoice.findUnique({ where: { sourceSalarySlipId: slip.id }, select: { id: true } });
  const invoiced = await staffInvoicedLineShiftIds(slip.companyId, slip.staffUserId, own?.id ?? null, db);
  const slipped = await slippedShiftIds(slip.companyId, slip.staffUserId, slip.id, db);
  return lines.filter((l) => {
    if (!l.shiftId) return false;
    return l.kind === "CANCEL_PAY" ? invoiced.cancelPay.has(l.shiftId) || slipped.cancelPay.has(l.shiftId) : invoiced.work.has(l.shiftId) || slipped.work.has(l.shiftId);
  });
}

// 支払明細を確定する時：ほかの支払明細・請求書で払う勤務が入っていないか確かめる（二重払いを防ぐ）
export async function assertNotPaidElsewhere(tx: Prisma.TransactionClient, slip: PaySlipRef, lines: PayLine[]) {
  await lockPayDocuments(tx, slip.companyId, slip.staffUserId);
  if ((await linesPaidElsewhere(tx, slip, lines)).length > 0) throw new Error("paid_elsewhere");
}

// ほかの支払明細・請求書で払う勤務の行を、この下書きから外す
export async function dropLinesPaidElsewhere(salarySlipId: string) {
  const slip = await prisma.salarySlip.findUniqueOrThrow({ where: { id: salarySlipId }, include: { lines: true } });
  if (slip.status !== "DRAFT") return;
  const paid = await linesPaidElsewhere(prisma, slip, slip.lines);
  await prisma.salarySlipLine.deleteMany({ where: { id: { in: paid.map((l) => l.id) } } });
}

// 給与計算画面の「単価未設定」警告から、対象のシフトをまとめて選んで
// 業務内容名を書き換える（表記ゆれの手直し用）。業務報告で選び直し済みなら
// WorkReport.taskName、まだならShift.taskNameを直す — どちらを直せば
// effectiveTaskNameの解決に反映されるかはunresolvedの各行が持つsourceで
// 判定済み（regenerateShiftLines参照）。companyId/staffUserIdで所有権も
// 確認し、他スタッフ・他社のレコードを書き換えられないようにする。
export async function renameUnresolvedTaskNames(params: {
  companyId: string;
  staffUserId: string;
  items: { shiftId: string; workReportId: string; source: "workReport" | "shift" }[];
  newTaskName: string;
}) {
  const workReportIds = params.items.filter((i) => i.source === "workReport").map((i) => i.workReportId);
  const shiftIds = params.items.filter((i) => i.source === "shift").map((i) => i.shiftId);

  await prisma.$transaction([
    ...(workReportIds.length > 0
      ? [
          prisma.workReport.updateMany({
            where: { id: { in: workReportIds }, staffUserId: params.staffUserId, shift: { companyId: params.companyId } },
            data: { taskName: params.newTaskName },
          }),
        ]
      : []),
    ...(shiftIds.length > 0
      ? [
          prisma.shift.updateMany({
            where: { id: { in: shiftIds }, staffUserId: params.staffUserId, companyId: params.companyId },
            data: { taskName: params.newTaskName },
          }),
        ]
      : []),
  ]);
}

function previousTargetMonth(targetMonth: string) {
  const [year, month] = targetMonth.split("-").map(Number);
  const d = new Date(Date.UTC(year, month - 1 - 1, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

// 前月分の明細（下書き/発行済み問わず）を取得 — カスタム項目/控除/支払日/
// 備考の引き継ぎで共通して使う。
async function findPreviousSalarySlip(params: { companyId: string; staffUserId: string; targetMonth: string }) {
  // 週払いで何枚もある月は、いちばん後の明細から引き継ぐ
  return prisma.salarySlip.findFirst({
    where: { companyId: params.companyId, staffUserId: params.staffUserId, targetMonth: previousTargetMonth(params.targetMonth) },
    orderBy: { sequence: "desc" },
    include: { lines: { where: { kind: "CUSTOM", autoKey: null }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }] } },
  });
}

// 前月に手入力したカスタム項目（kind: CUSTOM）を、前月と同じ数量・金額で新しい月に
// コピーしておく（控除と同じく全額引き継ぐ。営業手当など毎月決まった額の手当がそのまま入る）。
// その月に要らないものは✕で消すか数量を直す（前月の行自体は変更しない）。
// 月給の契約の人の「月給」「基本給」は契約から自動で入るので引き継がない。
async function carryOverCustomLines(
  salarySlipId: string,
  prevSlip: Awaited<ReturnType<typeof findPreviousSalarySlip>>,
  opts: { monthlyContract: boolean },
) {
  if (!prevSlip || prevSlip.lines.length === 0) return;
  const lines = prevSlip.lines.filter((l) => !(opts.monthlyContract && MANUAL_MONTHLY_LINE.test(l.description)));
  if (lines.length === 0) return;

  await prisma.salarySlipLine.createMany({
    // 前の月と同じ順番で並ぶように、順番も入れておく
    data: lines.map((l, i) => ({
      salarySlipId,
      kind: "CUSTOM" as const,
      description: l.description,
      hours: l.hours,
      rate: l.rate,
      amount: l.amount,
      sortOrder: i,
    })),
  });
}

// 対象月の雇用契約が月給か
async function isMonthlyContractAt(companyId: string, staffUserId: string, targetMonth: string) {
  const picked = pickContractForPeriod(await contractsWithWageVersions(companyId, staffUserId), await payrollPeriod(companyId, targetMonth));
  return picked?.contract.template.wageType === "MONTHLY";
}

// 支払明細を開く（無ければ作る）。週払いの2枚目以降は「＋次の分を作る」で作るので、無ければ1枚目を開く
export async function getOrCreateSalarySlip(params: {
  companyId: string;
  staffUserId: string;
  targetMonth: string;
  sequence?: number;
}) {
  const key = { companyId: params.companyId, staffUserId: params.staffUserId, targetMonth: params.targetMonth };
  let slip =
    params.sequence && params.sequence > 1
      ? await prisma.salarySlip.findUnique({ where: { companyId_staffUserId_targetMonth_sequence: { ...key, sequence: params.sequence } } })
      : null;
  slip ??= await prisma.salarySlip.findUnique({ where: { companyId_staffUserId_targetMonth_sequence: { ...key, sequence: 1 } } });

  if (!slip) {
    const prevSlip = await findPreviousSalarySlip(params);
    // 控除は前月の内容（固定項目の金額・率指定・カスタム控除）をそのまま
    // 全額引き継ぐ。前月の明細が無い場合だけ、金額0の固定項目で初期化する。
    const initialLabels =
      prevSlip || (await getEmploymentType(params.companyId, params.staffUserId, params.targetMonth)) !== "CONTRACTOR"
        ? FIXED_DEDUCTION_LABELS
        : CONTRACTOR_DEDUCTION_LABELS;
    const deductions: DeductionItem[] = prevSlip
      ? (prevSlip.deductions as DeductionItem[]).filter((d) => !d.auto)
      : initialLabels.map((label, i) => ({ id: `fixed-${i}`, label, amount: 0 }));
    slip = await prisma.salarySlip.create({
      data: {
        companyId: params.companyId,
        staffUserId: params.staffUserId,
        targetMonth: params.targetMonth,
        deductions,
        // 支払日は前の月の日付の1か月後
        paymentDay: nextMonthPaymentDay(prevSlip?.paymentDay),
        note: prevSlip?.note ?? null,
        // PDFの載せ方も前の月の明細から引き継ぐ
        groupShiftLines: prevSlip?.groupShiftLines ?? true,
        showWorkplace: prevSlip?.showWorkplace ?? true,
        lineOrder: (prevSlip?.lineOrder ?? []) as never,
      },
    });
    await carryOverCustomLines(slip.id, prevSlip, {
      monthlyContract: prevSlip ? await isMonthlyContractAt(params.companyId, params.staffUserId, params.targetMonth) : false,
    });
  }

  const { unresolved, invoicedCount } = await regenerateShiftLines({ ...key, sequence: slip.sequence });
  const full = await prisma.salarySlip.findUniqueOrThrow({
    where: { id: slip.id },
    include: { lines: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] } },
  });
  return { ...full, unresolved, invoicedCount };
}

export async function addCustomLine(params: {
  salarySlipId: string;
  description: string;
  hours: number;
  rate: number;
}) {
  return prisma.salarySlipLine.create({
    data: {
      salarySlipId: params.salarySlipId,
      kind: "CUSTOM",
      description: params.description,
      hours: params.hours,
      rate: params.rate,
      amount: Math.round(params.hours * params.rate),
    },
  });
}

export async function updateLine(lineId: string, changes: { hours?: number; rate?: number }) {
  const line = await prisma.salarySlipLine.findUniqueOrThrow({ where: { id: lineId } });
  const hours = changes.hours ?? line.hours;
  const rate = changes.rate ?? line.rate;
  // 欄を触っただけで変えていない時は「手で直した行」にしない
  if (hours === line.hours && rate === line.rate) return line;
  return prisma.$transaction(async (tx) => {
    // 手で足した行は単価が並び順の目印に入っているので、単価を直しても▲▼で決めた位置から動かないよう目印も直す
    if (line.kind !== "SHIFT" && rate !== line.rate) {
      await renameLineOrderKey(tx, line.salarySlipId, salarySlipPdfLineKey(line), salarySlipPdfLineKey({ description: line.description, rate }));
    }
    return tx.salarySlipLine.update({
      where: { id: lineId },
      data: { hours, rate, amount: Math.round(hours * rate), isManuallyEdited: true },
    });
  });
}

// 並び順（lineOrder）の目印を付け替える
async function renameLineOrderKey(tx: Prisma.TransactionClient, salarySlipId: string, from: string, to: string) {
  if (from === to) return;
  const slip = await tx.salarySlip.findUniqueOrThrow({ where: { id: salarySlipId }, select: { lineOrder: true } });
  const order = Array.isArray(slip.lineOrder) ? slip.lineOrder.filter((k): k is string => typeof k === "string") : [];
  if (!order.includes(from) || order.includes(to)) return;
  await tx.salarySlip.update({ where: { id: salarySlipId }, data: { lineOrder: order.map((k) => (k === from ? to : k)) } });
}

// SHIFT行を削除した場合、そのshiftIdをexcludedShiftIdsに記録しておかないと、
// 次にこの給料明細を開いた時（regenerateShiftLines）にまた自動生成されて
// 復活してしまう（削除してもisManuallyEditedな行として残るわけではない
// ため、上書き防止の対象外になってしまっていた）。CUSTOM行の削除はそのまま。
export async function deleteLine(lineId: string) {
  const line = await prisma.salarySlipLine.findUniqueOrThrow({ where: { id: lineId } });
  await prisma.$transaction(async (tx) => {
    // キャンセル補償の行は、給料明細の「この月のキャンセル」に戻す（外した扱いにはしない）
    if (line.kind === "CANCEL_PAY" && line.shiftId) {
      await tx.shiftCancellation.updateMany({ where: { shiftId: line.shiftId }, data: { staffPayAmount: null } });
    } else if (line.kind === "ALLOWANCE" || line.kind === "OVERTIME" || line.autoKey === MONTHLY_SALARY_KEY) {
      // 手当・残業・月給の行は作り直すと戻るので、外したことを覚えておく（「外した項目」から戻せる）
      const slip = await tx.salarySlip.findUniqueOrThrow({ where: { id: line.salarySlipId } });
      const keys = excludedKeysOf(slip.excludedLineKeys);
      keys.add(line.autoKey === MONTHLY_SALARY_KEY ? MONTHLY_SALARY_KEY : extraLineKey(line));
      await tx.salarySlip.update({ where: { id: line.salarySlipId }, data: { excludedLineKeys: Array.from(keys) } });
    } else if (line.kind === "SHIFT" && line.shiftId && stringList((await tx.salarySlip.findUniqueOrThrow({ where: { id: line.salarySlipId } })).includedShiftIds).includes(line.shiftId)) {
      // 前の月の入れ忘れから入れた勤務：✕で消すと、また入れ忘れの一覧に戻る（手当・残業の行も一緒に消す）
      const slip = await tx.salarySlip.findUniqueOrThrow({ where: { id: line.salarySlipId } });
      await tx.salarySlip.update({
        where: { id: slip.id },
        data: { includedShiftIds: stringList(slip.includedShiftIds).filter((id) => id !== line.shiftId) },
      });
      await tx.salarySlipLine.deleteMany({ where: { salarySlipId: slip.id, shiftId: line.shiftId, kind: { in: ["ALLOWANCE", "OVERTIME"] } } });
    } else if (line.kind === "SHIFT" && line.shiftId) {
      const slip = await tx.salarySlip.findUniqueOrThrow({ where: { id: line.salarySlipId } });
      const excludedShiftIds = new Set((slip.excludedShiftIds as string[]) ?? []);
      excludedShiftIds.add(line.shiftId);
      await tx.salarySlip.update({
        where: { id: line.salarySlipId },
        data: { excludedShiftIds: Array.from(excludedShiftIds) },
      });
      // その勤務の手当・残業の行も一緒に消す（発行した後に直している時は、作り直しで消えないため）
      await tx.salarySlipLine.deleteMany({ where: { salarySlipId: slip.id, shiftId: line.shiftId, kind: { in: ["ALLOWANCE", "OVERTIME"] } } });
    }
    await tx.salarySlipLine.delete({ where: { id: lineId } });
  });
}

// 勤務から入る控除（食堂の利用など）を✕で外す。作り直しても戻らないように覚えておく
export async function excludeAutoDeduction(salarySlipId: string, deductionId: string) {
  const slip = await prisma.salarySlip.findUniqueOrThrow({ where: { id: salarySlipId } });
  if (slip.status !== "DRAFT") throw new Error("not_draft");
  const keys = excludedKeysOf(slip.excludedLineKeys);
  const current = (slip.deductions as DeductionItem[]) ?? [];
  const target = current.find((d) => d.id === deductionId);
  if (!target) return;
  // 「外した項目」に名前を出すため、名前も一緒に覚える
  keys.add(`${autoDeductionKey(deductionId)}|${target.label}`);
  const deductions = current.filter((d) => d.id !== deductionId);
  await prisma.salarySlip.update({ where: { id: salarySlipId }, data: { excludedLineKeys: Array.from(keys), deductions: deductions as never } });
}

// ✕で外した自動の項目を戻す（次に明細を開いた時に入り直す）
export async function restoreExcludedLineKey(salarySlipId: string, key: string) {
  const slip = await prisma.salarySlip.findUniqueOrThrow({ where: { id: salarySlipId } });
  if (slip.status !== "DRAFT") throw new Error("not_draft");
  const keys = excludedKeysOf(slip.excludedLineKeys);
  keys.delete(key);
  await prisma.salarySlip.update({ where: { id: salarySlipId }, data: { excludedLineKeys: Array.from(keys) } });
}

// 手で入れた控除を✕で消す。消えたものが分からなくならないよう「消した控除」に残す（戻せる）
export async function removeDeduction(salarySlipId: string, deductionId: string) {
  const slip = await prisma.salarySlip.findUniqueOrThrow({ where: { id: salarySlipId } });
  if (slip.status !== "DRAFT") throw new Error("not_draft");
  const current = (slip.deductions as DeductionItem[]) ?? [];
  const target = current.find((d) => d.id === deductionId);
  if (!target) return;
  const removed = ((slip.removedDeductions as DeductionItem[]) ?? []).filter((d) => d.id !== deductionId);
  await prisma.salarySlip.update({
    where: { id: salarySlipId },
    data: { deductions: current.filter((d) => d.id !== deductionId) as never, removedDeductions: [...removed, target] as never },
  });
}

// 「消した控除」から戻す（元の金額・率のまま控除欄の最後に入る）
export async function restoreRemovedDeduction(salarySlipId: string, deductionId: string) {
  const slip = await prisma.salarySlip.findUniqueOrThrow({ where: { id: salarySlipId } });
  if (slip.status !== "DRAFT") throw new Error("not_draft");
  const removed = (slip.removedDeductions as DeductionItem[]) ?? [];
  const target = removed.find((d) => d.id === deductionId);
  if (!target) return;
  const current = ((slip.deductions as DeductionItem[]) ?? []).filter((d) => d.id !== deductionId);
  await prisma.salarySlip.update({
    where: { id: salarySlipId },
    data: { deductions: [...current, target] as never, removedDeductions: removed.filter((d) => d.id !== deductionId) as never },
  });
}

export async function updateDeductions(salarySlipId: string, deductions: DeductionItem[]) {
  return prisma.salarySlip.update({ where: { id: salarySlipId }, data: { deductions } });
}

export async function setSalarySlipGroupShiftLines(salarySlipId: string, groupShiftLines: boolean) {
  return prisma.salarySlip.update({ where: { id: salarySlipId }, data: { groupShiftLines } });
}

export async function setSalarySlipLineOrder(salarySlipId: string, lineOrder: string[]) {
  const keys = lineOrder.filter((k) => typeof k === "string" && k.length <= 500).slice(0, 1000);
  return prisma.salarySlip.updateMany({ where: { id: salarySlipId, status: "DRAFT" }, data: { lineOrder: keys } });
}

// 「この月のキャンセル」を✕で外す（キャンセル補償を払わない）。外した勤務の一覧から戻せる
export async function skipPayrollCancellation(salarySlipId: string, shiftId: string) {
  const slip = await prisma.salarySlip.findUniqueOrThrow({ where: { id: salarySlipId } });
  if (slip.status !== "DRAFT") throw new Error("not_draft");
  const shift = await prisma.shift.findFirst({
    where: { id: shiftId, companyId: slip.companyId, staffUserId: slip.staffUserId, cancellation: { isNot: null } },
    select: { id: true },
  });
  if (!shift) throw new Error("not_found");
  const excluded = new Set((slip.excludedShiftIds as string[]) ?? []);
  excluded.add(shiftId);
  await prisma.salarySlip.update({ where: { id: slip.id }, data: { excludedShiftIds: Array.from(excluded) } });
}

export async function setSalarySlipShowWorkplace(salarySlipId: string, showWorkplace: boolean) {
  return prisma.salarySlip.update({ where: { id: salarySlipId }, data: { showWorkplace } });
}

export async function setSalarySlipIssueDate(salarySlipId: string, issueDate: string) {
  const value = /^\d{4}-\d{2}-\d{2}$/.test(issueDate) ? issueDate : null;
  return prisma.salarySlip.updateMany({ where: { id: salarySlipId, status: "DRAFT" }, data: { issueDate: value } });
}

export async function setSalarySlipPaymentDay(salarySlipId: string, paymentDay: string) {
  return prisma.salarySlip.update({ where: { id: salarySlipId }, data: { paymentDay: paymentDay || null } });
}

export async function setSalarySlipNote(salarySlipId: string, note: string) {
  return prisma.salarySlip.update({ where: { id: salarySlipId }, data: { note: note || null } });
}

// 使用日数(paidLeaveDaysUsed)を変更した分は、スタッフの有給休暇残日数
// （CompanyMembership.paidLeaveBalance）からも増減させる — 月をまたいでも
// 繰り越されるようにするため（従来はSalarySlipごとの独立フィールドで、
// 月が変わるとリセットされていた）。年間付与日数（旧paidLeaveGrantDays）は
// スタッフ詳細側の付与履歴で管理するようになったため、ここでは扱わない。
export async function updatePaidLeave(
  salarySlipId: string,
  changes: { paidLeaveDaysUsed?: number; paidLeaveDailyRate?: number },
  createdByUserId: string,
) {
  if (changes.paidLeaveDaysUsed !== undefined && !isWholeDays(changes.paidLeaveDaysUsed)) throw new Error("invalid_days");
  if (changes.paidLeaveDailyRate !== undefined && !(Number.isInteger(changes.paidLeaveDailyRate) && changes.paidLeaveDailyRate >= 0)) throw new Error("invalid_rate");
  return prisma.$transaction(async (tx) => {
    const slip = await tx.salarySlip.findUniqueOrThrow({ where: { id: salarySlipId } });
    if (changes.paidLeaveDaysUsed !== undefined && changes.paidLeaveDaysUsed !== slip.paidLeaveDaysUsed) {
      const membership = await tx.companyMembership.findFirstOrThrow({
        where: { companyId: slip.companyId, userId: slip.staffUserId },
      });
      await recordPaidLeaveUsageDelta(tx, {
        membershipId: membership.id,
        deltaDays: changes.paidLeaveDaysUsed - slip.paidLeaveDaysUsed,
        usedFrom: (await payrollPeriod(slip.companyId, slip.targetMonth)).start,
        createdByUserId,
        note: `${slip.targetMonth}分の使用日数を${slip.paidLeaveDaysUsed}日→${changes.paidLeaveDaysUsed}日に変更`,
      });
    }
    return tx.salarySlip.update({ where: { id: salarySlipId }, data: changes });
  });
}

function computeTotals(slip: { lines: { amount: number }[]; deductions: unknown; paidLeaveDaysUsed: number; paidLeaveDailyRate: number }) {
  const grossFromShifts = slip.lines.reduce((sum, l) => sum + l.amount, 0);
  const paidLeaveAmount = slip.paidLeaveDaysUsed * slip.paidLeaveDailyRate;
  const gross = grossFromShifts + paidLeaveAmount;
  const deductions = (slip.deductions as DeductionItem[]) ?? [];
  const totalDeductions = deductions.reduce((sum, d) => sum + d.amount, 0);
  const net = gross - totalDeductions;
  return { grossFromShifts, paidLeaveAmount, gross, totalDeductions, net };
}

// 内容を修正する: 発行済みの明細を下書きに戻して編集可能にする
// （invoicing.tsのreopenInvoiceForEditと同じ考え方）。同月内の再発行は
// 引き続き無料のまま — 修正のたびに課金すると使われなくなるため、
// 「同月内は1回課金すればあとは何度でも直せる」という運用にしている。
export async function reopenSalarySlip(salarySlipId: string) {
  return prisma.salarySlip.update({ where: { id: salarySlipId }, data: { status: "DRAFT" } });
}

// 発行: 1 Tee per issuance, but a re-issue targeting the SAME month is free
// since the initial issue already charged for it (chat25/27/29). Every
// issuance snapshots the full computed document for the watermark-preview /
// re-download history.
export async function issueSalarySlip(params: { salarySlipId: string; issuedByUserId: string }) {
  const slip = await prisma.salarySlip.findUniqueOrThrow({
    where: { id: params.salarySlipId },
    include: { lines: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] }, staff: true, issues: true },
  });

  // 同じ人・同じ月は何枚発行しても1回分（週払いの2枚目以降・直して出し直し）
  const alreadyIssuedThisMonth =
    slip.issues.length > 0 ||
    (await prisma.salarySlipIssue.count({ where: { salarySlip: { companyId: slip.companyId, staffUserId: slip.staffUserId, targetMonth: slip.targetMonth } } })) > 0;
  const totals = computeTotals(slip);
  // 有給休暇を設定済み（付与管理を開始済み）かどうかはPDFの有給行の表示要否に
  // 使う — 発行時点の状態をスナップショットに固定する。
  const membership = await prisma.companyMembership.findFirst({
    where: { companyId: slip.companyId, userId: slip.staffUserId },
    select: { nextPaidLeaveGrantDate: true, hireDateProvisional: true, paidLeaveBalance: true, bankName: true, branchName: true, accountType: true, accountNumber: true, accountHolderName: true },
  });
  const paidLeaveConfigured = isPaidLeaveConfigured(membership);
  const period = await salarySlipRange(slip);

  return prisma.$transaction(async (tx) => {
    // 別の画面などからほぼ同時に2回発行しても、課金と発行は1回だけ
    const claimed = await tx.salarySlip.updateMany({ where: { id: slip.id, status: "DRAFT" }, data: { status: "ISSUED" } });
    if (claimed.count === 0) throw new Error("already_issued");
    await assertNotPaidElsewhere(tx, slip, slip.lines);
    let countsAgainstQuota = false;
    let chargedTee = false;

    if (!alreadyIssuedThisMonth) {
      const company = await tx.company.findUniqueOrThrow({ where: { id: slip.companyId }, select: { planTier: true } });
      countsAgainstQuota = await hasRemainingPdfQuota(tx, slip.companyId, company.planTier, slip.targetMonth);
      if (!countsAgainstQuota) {
        chargedTee = true;
        await postLedgerEntry(tx, {
          companyId: slip.companyId,
          type: "CONSUME_SALARY_ISSUE",
          amount: -1,
          createdByUserId: params.issuedByUserId,
        });
      }
    }

    return tx.salarySlipIssue.create({
      data: {
        salarySlipId: slip.id,
        companyId: slip.companyId,
        targetMonth: slip.targetMonth,
        chargedTee,
        countsAgainstQuota,
        snapshot: {
          staffName: slip.staff.name,
          targetMonth: slip.targetMonth,
          // 締め日が末日でない会社は、発行した時点の対象期間を残す
          periodRangeLabel: period.label,
          paymentDay: slip.paymentDay,
          note: slip.note,
          groupShiftLines: slip.groupShiftLines,
          showWorkplace: slip.showWorkplace,
          lineOrder: slip.lineOrder,
          lines: slip.lines,
          deductions: slip.deductions,
          paidLeaveDaysUsed: slip.paidLeaveDaysUsed,
          paidLeaveDailyRate: slip.paidLeaveDailyRate,
          paidLeaveConfigured,
          // 発行した時点の振込先（振込一覧で「前回から振込先が変わった」を知らせるため）
          bank: {
            bankName: membership?.bankName ?? null,
            branchName: membership?.branchName ?? null,
            accountType: membership?.accountType ?? null,
            accountNumber: membership?.accountNumber ?? null,
            accountHolderName: membership?.accountHolderName ?? null,
          },
          ...totals,
          // 発行日を手で入れていればその日、無ければ発行した日
          issuedAt: slip.issueDate && /^\d{4}-\d{2}-\d{2}$/.test(slip.issueDate) ? slip.issueDate : new Date().toISOString(),
        },
      },
    });
  });
}

export function getTotals(slip: { lines: { amount: number }[]; deductions: unknown; paidLeaveDaysUsed: number; paidLeaveDailyRate: number }) {
  return computeTotals(slip);
}

export async function listSalarySlipsForCompany(companyId: string, targetMonth: string) {
  return prisma.salarySlip.findMany({
    where: { companyId, targetMonth },
    include: { staff: true, lines: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] }, issues: true, staffInvoice: { select: { status: true, returnReason: true, lastIssued: true } } },
    orderBy: [{ createdAt: "asc" }, { sequence: "asc" }],
  });
}

// 給料明細から×で外した勤務（承認済みの勤務だけ）。明細の下に出し、「明細に戻す」で戻せるようにする
export async function listExcludedSalaryShifts(salarySlipId: string) {
  const slip = await prisma.salarySlip.findUniqueOrThrow({ where: { id: salarySlipId } });
  const ids = (slip.excludedShiftIds as string[]) ?? [];
  if (ids.length === 0) return [];
  const reports = await prisma.workReport.findMany({
    where: { shiftId: { in: ids }, staffUserId: slip.staffUserId, outcome: "WORKED", approvalStatus: "APPROVED" },
    include: { shift: { select: { id: true, date: true, taskName: true } } },
  });
  // ✕で外したキャンセル（キャンセル補償を払わないことにしたもの）も出す
  const reportShiftIds = new Set(reports.map((r) => r.shiftId));
  const cancelled = await prisma.shift.findMany({
    where: { id: { in: ids.filter((id) => !reportShiftIds.has(id)) }, staffUserId: slip.staffUserId, cancellation: { isNot: null } },
    select: { id: true, date: true },
  });
  const workplaces = await resolveWorkplaceNamesByShiftId([...reports.map((r) => r.shiftId), ...cancelled.map((s) => s.id)]);
  return [
    ...reports.map((r) => ({
      shiftId: r.shiftId,
      date: r.shift.date.toISOString().slice(0, 10),
      taskName: r.taskName ?? r.shift.taskName,
      workplace: workplaces.get(r.shiftId) ?? null,
      cancelled: false,
    })),
    ...cancelled.map((s) => ({
      shiftId: s.id,
      date: s.date.toISOString().slice(0, 10),
      taskName: null,
      workplace: workplaces.get(s.id) ?? "社内",
      cancelled: true,
    })),
  ].sort((a, b) => a.date.localeCompare(b.date));
}

// ×で外した勤務を明細に戻す（今の単価で計算し直した行を入れる）
export async function restoreExcludedSalaryShift(salarySlipId: string, shiftId: string) {
  const slip = await prisma.salarySlip.findUniqueOrThrow({ where: { id: salarySlipId } });
  if (slip.status !== "DRAFT") throw new Error("not_draft");
  const excluded = ((slip.excludedShiftIds as string[]) ?? []).filter((id) => id !== shiftId);
  const shift = await prisma.shift.findFirst({ where: { id: shiftId, staffUserId: slip.staffUserId }, select: { date: true } });
  // 前の月の入れ忘れを❌にしたもの：戻すと、また入れ忘れの一覧に出る（そこで入れるかを選ぶ）
  if (shift && shift.date < (await payrollPeriod(slip.companyId, slip.targetMonth)).start) {
    await prisma.salarySlip.update({ where: { id: slip.id }, data: { excludedShiftIds: excluded } });
    return;
  }
  await prisma.$transaction(async (tx) => {
    await tx.salarySlip.update({ where: { id: slip.id }, data: { excludedShiftIds: excluded } });
    if (!shift) return;
    const day = shift.date;
    const { lines } = await computeApprovedWorkLines({
      companyId: slip.companyId,
      staffUserId: slip.staffUserId,
      targetMonth: slip.targetMonth,
      range: { start: day, end: new Date(day.getTime() + 24 * 3600e3) },
      includeCancelPay: true,
    });
    const line = lines.find((l) => l.shiftId === shiftId && isShiftWorkLine(l));
    const exists = await tx.salarySlipLine.count({ where: { salarySlipId: slip.id, shiftId, kind: "SHIFT" } });
    if (line && exists === 0) {
      await tx.salarySlipLine.create({
        data: { salarySlipId: slip.id, shiftId, kind: "SHIFT", description: line.description, hours: line.hours, rate: line.rate, amount: line.amount },
      });
    }
    // その勤務の手当・キャンセル補償も戻す
    await tx.salarySlipLine.deleteMany({ where: { salarySlipId: slip.id, shiftId, kind: { in: ["ALLOWANCE", "CANCEL_PAY", "OVERTIME"] } } });
    for (const a of lines.filter((l) => l.shiftId === shiftId && isAutoExtraLine(l))) {
      await tx.salarySlipLine.create({
        data: { salarySlipId: slip.id, shiftId, kind: a.kind!, description: a.description, hours: a.hours, rate: a.rate, amount: a.amount },
      });
    }
  });
}

// 給料明細の下書きを消す（手で足した行・控除・メモも消える。勤務の行は開き直せば作り直される）。
// 発行してから「内容を修正する」で下書きに戻したものも消せる。発行したPDFはスタッフからも見えなくなる
// （発行の記録は無料枠・Teeの数え方に使うので、明細から切り離して残す）
// 週払い：この明細の「◯日まで」を決める（業務委託の人の、下書きのいちばん後の明細だけ）。null＝締め日まで
export async function setSalarySlipPeriodEnd(salarySlipId: string, periodEnd: string | null) {
  const slip = await prisma.salarySlip.findUniqueOrThrow({ where: { id: salarySlipId } });
  if (slip.status !== "DRAFT") throw new Error("not_draft");
  if ((await getEmploymentType(slip.companyId, slip.staffUserId, slip.targetMonth)) !== "CONTRACTOR") throw new Error("not_contractor");
  const later = await prisma.salarySlip.count({
    where: { companyId: slip.companyId, staffUserId: slip.staffUserId, targetMonth: slip.targetMonth, sequence: { gt: slip.sequence } },
  });
  if (later > 0) throw new Error("not_latest");
  const range = await salarySlipRange({ ...slip, periodEnd: null });
  let value: string | null = null;
  if (periodEnd) {
    const d = parseYmd(periodEnd);
    if (!d || periodEnd < range.firstDay || periodEnd > range.monthLastDay) throw new Error("invalid_date");
    value = periodEnd === range.monthLastDay ? null : periodEnd;
  }
  await prisma.salarySlip.update({ where: { id: slip.id }, data: { periodEnd: value } });
}

// 週払い：この明細の次の分がどの日から始まるか（次の分を作れない時は null）。
// 「◯日まで」を月末までにしていても、入っている最後の勤務日より後にまだ勤務があれば次の分を作れる
// （日付を選び間違えて月末までにしたまま発行した時のため）。その時は fixPeriodEnd＝入っている最後の勤務日に直す
export async function nextSalarySlipStart(slip: { id: string; companyId: string; staffUserId: string; targetMonth: string; sequence: number; periodEnd: string | null; includedShiftIds?: unknown }) {
  const range = await salarySlipRange(slip);
  const dayAfter = (d: string) => ymd(new Date(new Date(`${d}T00:00:00.000Z`).getTime() + DAY_MS));
  if (range.lastDay < range.monthLastDay) return { fromDay: dayAfter(range.lastDay), fixPeriodEnd: null };
  const lines = await prisma.salarySlipLine.findMany({
    where: { salarySlipId: slip.id, shiftId: { not: null } },
    select: { shift: { select: { date: true } } },
  });
  const dates = lines.map((l) => l.shift?.date).filter((d): d is Date => Boolean(d));
  if (dates.length === 0) return null;
  const lastWork = new Date(Math.max(...dates.map((d) => d.getTime())));
  if (lastWork >= new Date(`${range.monthLastDay}T00:00:00.000Z`)) return null;
  const later = await prisma.shift.count({
    where: { companyId: slip.companyId, staffUserId: slip.staffUserId, date: { gt: lastWork, lt: range.end }, status: "CONFIRMED" },
  });
  if (later === 0) return null;
  return { fromDay: dayAfter(ymd(lastWork)), fixPeriodEnd: ymd(lastWork) };
}

// 週払い：この月の次の分の支払明細を作る（前の明細をスタッフに確認を依頼した・発行した後だけ）。作った明細の番号を返す
export async function createNextSalarySlip(params: { companyId: string; staffUserId: string; targetMonth: string }) {
  const latest = await prisma.salarySlip.findFirst({
    where: { companyId: params.companyId, staffUserId: params.staffUserId, targetMonth: params.targetMonth },
    orderBy: { sequence: "desc" },
  });
  if (!latest || latest.status === "DRAFT") throw new Error("latest_is_draft");
  if ((await getEmploymentType(params.companyId, params.staffUserId, params.targetMonth)) !== "CONTRACTOR") throw new Error("not_contractor");
  const next = await nextSalarySlipStart(latest);
  if (!next) throw new Error("month_done");
  // 月末までにしてあった明細は、入っている最後の勤務日までに直してから次の分を作る（期間がずれないように）
  if (next.fixPeriodEnd) await prisma.salarySlip.update({ where: { id: latest.id }, data: { periodEnd: next.fixPeriodEnd } });
  const created = await prisma.salarySlip.create({
    data: {
      companyId: params.companyId,
      staffUserId: params.staffUserId,
      targetMonth: params.targetMonth,
      sequence: latest.sequence + 1,
      // 控除・支払日・備考・PDFの載せ方は前の分と同じ（手で足した行は引き継がない）
      deductions: ((latest.deductions as DeductionItem[]) ?? []).filter((d) => !d.auto) as never,
      paymentDay: latest.paymentDay,
      note: latest.note,
      groupShiftLines: latest.groupShiftLines,
      showWorkplace: latest.showWorkplace,
      lineOrder: (latest.lineOrder ?? []) as never,
    },
  });
  return created.sequence;
}

// 同じ月に何枚もある時（週払い）の「（2枚目）12/8〜12/14」のような見出し
export async function salarySlipPartLabels(slips: { id: string; companyId: string; staffUserId: string; targetMonth: string; sequence: number; periodEnd: string | null; includedShiftIds?: unknown }[]) {
  const counts = new Map<string, number>();
  for (const s of slips) counts.set(`${s.staffUserId}|${s.targetMonth}`, (counts.get(`${s.staffUserId}|${s.targetMonth}`) ?? 0) + 1);
  const out = new Map<string, string>();
  for (const s of slips) {
    const range = await salarySlipRange(s);
    if (s.sequence === 1 && !range.partLabel && counts.get(`${s.staffUserId}|${s.targetMonth}`) === 1) continue;
    out.set(s.id, `${s.sequence > 1 ? `（${s.sequence}枚目）` : ""}${range.untilLabel}`);
  }
  return out;
}

// 明細を消す・前の内容に戻す時に、使用日数の差を有給の残日数にも反映する（退職などで所属が無ければ何もしない）
export async function returnPaidLeaveDays(
  tx: Prisma.TransactionClient,
  slip: { companyId: string; staffUserId: string; targetMonth: string; paidLeaveDaysUsed: number },
  params: { daysAfter: number; userId: string; note: string },
) {
  const deltaDays = params.daysAfter - slip.paidLeaveDaysUsed;
  if (deltaDays === 0) return;
  const membership = await tx.companyMembership.findFirst({ where: { companyId: slip.companyId, userId: slip.staffUserId }, select: { id: true } });
  if (!membership) return;
  await recordPaidLeaveUsageDelta(tx, { membershipId: membership.id, deltaDays, usedFrom: (await payrollPeriod(slip.companyId, slip.targetMonth)).start, createdByUserId: params.userId, note: params.note });
}

export async function deleteDraftSalarySlip(salarySlipId: string, userId: string) {
  const slip = await prisma.salarySlip.findUniqueOrThrow({ where: { id: salarySlipId }, include: { staffInvoice: { select: { lastIssued: true } } } });
  // スタッフが発行した請求書を直している明細は消さない（「修正をやめる」で元に戻せる）
  if (slip.status !== "DRAFT" || slip.staffInvoice?.lastIssued) throw new Error("not_deletable");
  // 週払いで後の分の明細があるものは消さない（期間がずれるため）
  const later = await prisma.salarySlip.count({
    where: { companyId: slip.companyId, staffUserId: slip.staffUserId, targetMonth: slip.targetMonth, sequence: { gt: slip.sequence } },
  });
  if (later > 0) throw new Error("not_deletable");
  await prisma.$transaction(async (tx) => {
    await returnPaidLeaveDays(tx, slip, { daysAfter: 0, userId, note: `${slip.targetMonth}分の給料明細を削除したため、使用日数を戻しました` });
    await tx.salarySlip.delete({ where: { id: slip.id } });
  });
}

// 「内容を修正する」で下書きに戻した明細を、最後に発行した内容に戻して発行済みにする（修正をやめる）
export async function cancelSalarySlipRevision(salarySlipId: string, userId: string) {
  const slip = await prisma.salarySlip.findUniqueOrThrow({ where: { id: salarySlipId }, include: { issues: { orderBy: { issuedAt: "desc" }, take: 1 } } });
  const latest = slip.issues[0];
  if (slip.status !== "DRAFT" || !latest) throw new Error("not_revising");
  const snap = latest.snapshot as unknown as {
    paymentDay?: string | null;
    note?: string | null;
    groupShiftLines?: boolean;
    showWorkplace?: boolean;
    lineOrder?: unknown;
    lines?: { kind: "SHIFT" | "CUSTOM" | "ALLOWANCE"; shiftId: string | null; description: string; hours: number; rate: number; amount: number; sortOrder?: number; isManuallyEdited?: boolean }[];
    deductions?: unknown;
    paidLeaveDaysUsed?: number;
    paidLeaveDailyRate?: number;
  };
  await prisma.$transaction(async (tx) => {
    // 修正中に、ほかの支払明細・請求書へ入れた勤務があれば戻さない（二重払いになる）
    await assertNotPaidElsewhere(tx, slip, snap.lines ?? []);
    await returnPaidLeaveDays(tx, slip, {
      daysAfter: snap.paidLeaveDaysUsed ?? slip.paidLeaveDaysUsed,
      userId,
      note: `${slip.targetMonth}分の修正をやめたため、使用日数を戻しました`,
    });
    await tx.salarySlipLine.deleteMany({ where: { salarySlipId: slip.id } });
    for (const l of snap.lines ?? []) {
      await tx.salarySlipLine.create({
        data: {
          salarySlipId: slip.id,
          shiftId: l.shiftId ?? null,
          kind: l.kind,
          description: l.description,
          hours: l.hours,
          rate: l.rate,
          amount: l.amount,
          sortOrder: l.sortOrder ?? 0,
          isManuallyEdited: l.isManuallyEdited ?? false,
        },
      });
    }
    await tx.salarySlip.update({
      where: { id: slip.id },
      data: {
        status: "ISSUED",
        paymentDay: snap.paymentDay ?? slip.paymentDay,
        note: snap.note ?? slip.note,
        groupShiftLines: snap.groupShiftLines ?? slip.groupShiftLines,
        showWorkplace: snap.showWorkplace ?? slip.showWorkplace,
        lineOrder: (snap.lineOrder ?? slip.lineOrder) as never,
        deductions: (snap.deductions ?? slip.deductions) as never,
        paidLeaveDaysUsed: snap.paidLeaveDaysUsed ?? slip.paidLeaveDaysUsed,
        paidLeaveDailyRate: snap.paidLeaveDailyRate ?? slip.paidLeaveDailyRate,
      },
    });
  });
}

// 「✕で外した項目」の一覧（戻すボタン用）
export function excludedLineItems(value: unknown): { key: string; label: string; kind: "line" | "deduction" }[] {
  return [...excludedKeysOf(value)].map((key) => {
    if (key === MONTHLY_SALARY_KEY) return { key, label: "月給", kind: "line" as const };
    if (key.startsWith("DEDUCTION|")) return { key, label: key.split("|").slice(2).join("|") || "控除", kind: "deduction" as const };
    return { key, label: key.split("|").slice(2).join("|"), kind: "line" as const };
  });
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.length > 0) : [];
}

function monthsBefore(targetMonth: string, n: number) {
  const [y, m] = targetMonth.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 - n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

// leftover：前の月を途中までにした（週払い）残りの勤務。それ以外は入れ忘れ
export type MissedEarlierShift = { shiftId: string; date: string; description: string; amount: number; leftover: boolean };

// 前の月までに、明細（支払明細）にも請求書にも入っていない承認済みの勤務。
// その月の明細を発行した後に承認した勤務など。明細を作った月（発行済み・確認を依頼した・請求書になった）だけを見る
// （その月に明細を作っていなければ、アプリで給料を出していない月として扱う）。
// どこかの明細で✕・❌にした勤務、入れた勤務は出さない。半年前までを見る
export async function listMissedEarlierShifts(slip: { id: string; companyId: string; staffUserId: string; targetMonth: string }): Promise<MissedEarlierShift[]> {
  const earlier = await prisma.salarySlip.findMany({
    where: {
      companyId: slip.companyId,
      staffUserId: slip.staffUserId,
      targetMonth: { lt: slip.targetMonth, gte: monthsBefore(slip.targetMonth, 6) },
      OR: [{ status: { not: "DRAFT" } }, { issues: { some: {} } }],
    },
    select: { targetMonth: true },
    orderBy: { targetMonth: "asc" },
  });
  if (earlier.length === 0) return [];
  const slips = await prisma.salarySlip.findMany({
    where: { companyId: slip.companyId, staffUserId: slip.staffUserId },
    select: { excludedShiftIds: true, includedShiftIds: true, lines: { where: { shiftId: { not: null } }, select: { shiftId: true } } },
  });
  const settled = new Set<string>();
  for (const s of slips) {
    for (const id of stringList(s.excludedShiftIds)) settled.add(id);
    for (const id of stringList(s.includedShiftIds)) settled.add(id);
    for (const l of s.lines) if (l.shiftId) settled.add(l.shiftId);
  }
  for (const id of (await staffInvoicedLineShiftIds(slip.companyId, slip.staffUserId)).work) settled.add(id);
  const out: MissedEarlierShift[] = [];
  // 週払いで同じ月に何枚もあっても、月ごとに1回だけ見る
  for (const e of [...new Set(earlier.map((x) => x.targetMonth))].map((targetMonth) => ({ targetMonth }))) {
    const period = await payrollPeriod(slip.companyId, e.targetMonth);
    // まず軽く数える（ほとんどの月は0件）
    const candidates = await prisma.workReport.count({
      where: {
        staffUserId: slip.staffUserId,
        outcome: "WORKED",
        approvalStatus: "APPROVED",
        computedMinutes: { gt: 0 },
        shiftId: { notIn: [...settled] },
        shift: { companyId: slip.companyId, date: { gte: period.start, lt: period.end } },
      },
    });
    if (candidates === 0) continue;
    // 月給の人の勤務など、明細の行にならない勤務は入れ忘れではない
    const { lines } = await computeApprovedWorkLines({
      companyId: slip.companyId,
      staffUserId: slip.staffUserId,
      targetMonth: e.targetMonth,
      excludedShiftIds: settled,
    });
    const cutoff = e.targetMonth === previousTargetMonth(slip.targetMonth) ? await previousMonthCutoff(slip, e.targetMonth) : null;
    for (const l of lines.filter(isShiftWorkLine)) {
      const date = l.description.slice(0, 10);
      out.push({ shiftId: l.shiftId, date, description: l.description, amount: l.amount, leftover: Boolean(cutoff && date > ymd(cutoff)) });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

// 入れ忘れの勤務をこの明細に入れる（勤務の行と、その勤務の手当・残業の行）
export async function includeMissedEarlierShifts(salarySlipId: string, shiftIds: string[]) {
  const slip = await prisma.salarySlip.findUniqueOrThrow({ where: { id: salarySlipId } });
  if (slip.status !== "DRAFT") throw new Error("not_draft");
  const missed = new Set((await listMissedEarlierShifts(slip)).map((m) => m.shiftId));
  const ids = [...new Set(shiftIds)].filter((id) => missed.has(id));
  if (ids.length === 0) return;
  const { lines } = await computeApprovedWorkLines({
    companyId: slip.companyId,
    staffUserId: slip.staffUserId,
    targetMonth: slip.targetMonth,
    range: { start: new Date(0), end: new Date(0) },
    extraShiftIds: ids,
  });
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "SalarySlip" WHERE id = ${slip.id} FOR UPDATE`;
    const current = await tx.salarySlip.findUniqueOrThrow({ where: { id: slip.id }, select: { includedShiftIds: true } });
    await tx.salarySlip.update({ where: { id: slip.id }, data: { includedShiftIds: [...new Set([...stringList(current.includedShiftIds), ...ids])] } });
    await tx.salarySlipLine.deleteMany({ where: { salarySlipId: slip.id, shiftId: { in: ids } } });
    for (const l of lines.filter((l) => ids.includes(l.shiftId) && (isShiftWorkLine(l) || isAutoExtraLine(l)))) {
      await tx.salarySlipLine.create({
        data: { salarySlipId: slip.id, shiftId: l.shiftId, kind: l.kind ?? "SHIFT", description: l.description, hours: l.hours, rate: l.rate, amount: l.amount },
      });
    }
  });
}

// 入れ忘れの勤務を❌（払わない）：この明細の「✕で外した勤務」に残り、翌月からは出ない
export async function dismissMissedEarlierShift(salarySlipId: string, shiftId: string) {
  const slip = await prisma.salarySlip.findUniqueOrThrow({ where: { id: salarySlipId } });
  if (slip.status !== "DRAFT") throw new Error("not_draft");
  const missed = await listMissedEarlierShifts(slip);
  if (!missed.some((m) => m.shiftId === shiftId)) return;
  await prisma.salarySlip.update({ where: { id: slip.id }, data: { excludedShiftIds: [...new Set([...stringList(slip.excludedShiftIds), shiftId])] } });
}
