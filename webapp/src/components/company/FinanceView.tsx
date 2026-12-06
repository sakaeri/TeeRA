"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { NoteAttachmentList, NoteAttachmentPicker } from "@/components/NoteAttachments";
import { noteAttachmentView, type NoteAttachmentInput } from "@/lib/noteAttachments";
import type { FinanceDetail, FinanceRow } from "@/lib/domain/teamFinance";
import {
  createTeamExpenseAction,
  deleteTeamExpenseAction,
  addExpensePresetAction,
  deleteExpensePresetAction,
  setStaffFinanceTeamAction,
  addProfitDeductionAction,
  deleteProfitDeductionAction,
  setFinanceSocialInsuranceAction,
  setFinanceFiscalStartMonthAction,
  updateTeamExpenseAction,
} from "@/app/company/finance/actions";
import { fiscalYearLabel, fiscalYearMonths, fiscalYearOf, fiscalYearRangeLabel } from "@/lib/fiscalYear";

const HQ_KEY = "hq";

function yen(n: number) {
  return `${n < 0 ? "−" : ""}¥${Math.abs(n).toLocaleString("ja-JP")}`;
}

function rate(profit: number, revenue: number) {
  if (revenue <= 0) return "—";
  return `${Math.round((profit / revenue) * 1000) / 10}%`;
}

function addMonths(monthStr: string, delta: number) {
  const [y, m] = monthStr.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

type Expense = FinanceDetail["expenses"][number];
type TeamOption = { id: string; name: string };
type Preset = {
  id: string;
  teamId: string | null;
  name: string;
  amount: number;
};
type Deduction = { id: string; name: string; rateBp: number };

function percentLabel(rateBp: number) {
  return `${rateBp / 100}%`;
}

// 利益から◯％を引く。利益が0以下なら引かない（1円未満は切り捨て）
function deductionsOf(profit: number, deductions: Deduction[]) {
  const items = deductions.map((d) => ({
    ...d,
    amount: profit > 0 ? Math.floor((profit * d.rateBp) / 10000) : 0,
  }));
  return { items, after: profit - items.reduce((s, it) => s + it.amount, 0) };
}

const NAV_BUTTON = "rounded-full p-1.5 text-muted hover:bg-background hover:text-primary";

function Chevron({ dir }: { dir: "left" | "right" }) {
  return (
    <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4">
      <path
        d={dir === "left" ? "M12.5 15L7.5 10L12.5 5" : "M7.5 15L12.5 10L7.5 5"}
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function FinanceView({
  mode,
  targetMonth,
  fiscalStartMonth,
  todayMonth,
  minMonth,
  rows,
  details,
  teams,
  canUseHq,
  presets,
  deductions,
  includeSocialInsurance,
}: {
  mode: "month" | "year";
  // 年間のときは年度の最初の月
  targetMonth: string;
  // 年度初めの月（1〜12）
  fiscalStartMonth: number;
  todayMonth: string;
  minMonth: string | null;
  rows: FinanceRow[];
  details: Record<string, FinanceDetail>;
  teams: TeamOption[];
  canUseHq: boolean;
  presets: Preset[];
  deductions: Deduction[];
  includeSocialInsurance: boolean;
}) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [form, setForm] = useState<{
    expense: Expense | null;
    teamKey: string;
  } | null>(null);
  const year = Number(targetMonth.slice(0, 4));
  const month = Number(targetMonth.slice(5, 7));
  // 年間は年度（年度初めの月から12か月）。月別から「年間」を押したら、その月が入る年度を開く
  const fiscalYear = mode === "year" ? year : fiscalYearOf(targetMonth, fiscalStartMonth);
  const fiscalMonths = fiscalYearMonths(fiscalYear, fiscalStartMonth);

  const total = rows.reduce(
    (s, r) => ({
      revenue: s.revenue + r.revenue,
      labor: s.labor + r.labor,
      expenses: s.expenses + r.expenses,
      profit: s.profit + r.profit,
    }),
    { revenue: 0, labor: 0, expenses: 0, profit: 0 },
  );
  // 利益は、引く項目があれば引いた後の額を出す。チームごとに計算して足す
  // （赤字のチームからは引かないので、全体の利益から計算すると合わない）
  const profitOf = (profit: number) => deductionsOf(profit, deductions).after;
  const totalProfit = rows.reduce((s, r) => s + profitOf(r.profit), 0);
  const anyDraft = rows.some((r) => r.hasDraft);
  const openRow = rows.find((r) => r.key === openKey) ?? null;
  const periodLabel = mode === "year" ? fiscalYearLabel(fiscalYear, fiscalStartMonth) : `${year}年${month}月`;
  const periodRange = mode === "year" ? fiscalYearRangeLabel(fiscalYear, fiscalStartMonth) : null;

  const prevHref = mode === "year" ? `/company/finance?year=${fiscalYear - 1}` : `/company/finance?month=${addMonths(targetMonth, -1)}`;
  const nextHref = mode === "year" ? `/company/finance?year=${fiscalYear + 1}` : `/company/finance?month=${addMonths(targetMonth, 1)}`;
  const prevDisabled =
    minMonth !== null && (mode === "year" ? fiscalYearMonths(fiscalYear - 1, fiscalStartMonth)[11] < minMonth : targetMonth <= minMonth);
  const monthHref = `/company/finance?month=${fiscalMonths.includes(todayMonth) ? todayMonth : fiscalMonths[11]}`;
  const canAddExpense = canUseHq || teams.length > 0;
  const defaultTeamKey = (key: string | null) => (key && key !== HQ_KEY ? key : canUseHq ? HQ_KEY : (teams[0]?.id ?? HQ_KEY));

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex rounded-lg border border-border bg-white p-0.5 text-sm">
          <Link href={monthHref} className={`rounded-md px-3 py-1 font-semibold ${mode === "month" ? "bg-primary text-white" : "text-muted"}`}>
            月別
          </Link>
          <Link
            href={`/company/finance?year=${fiscalYear}`}
            className={`rounded-md px-3 py-1 font-semibold ${mode === "year" ? "bg-primary text-white" : "text-muted"}`}
          >
            年間
          </Link>
        </div>
        <div className="flex items-center gap-1">
          {prevDisabled ? (
            <span className={`${NAV_BUTTON} cursor-not-allowed text-border`} aria-hidden>
              <Chevron dir="left" />
            </span>
          ) : (
            <Link href={prevHref} aria-label={mode === "year" ? "前の年度" : "前の月"} className={NAV_BUTTON}>
              <Chevron dir="left" />
            </Link>
          )}
          <span className="flex flex-col items-center px-2 leading-tight">
            <span className="font-serif-jp text-base font-bold whitespace-nowrap" data-testid="finance-period">
              {periodLabel}
            </span>
            {periodRange ? <span className="text-[11px] text-muted whitespace-nowrap">{periodRange}</span> : null}
          </span>
          <Link href={nextHref} aria-label={mode === "year" ? "次の年度" : "次の月"} className={NAV_BUTTON}>
            <Chevron dir="right" />
          </Link>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="rounded-lg border border-primary bg-white px-3 py-1.5 text-sm font-semibold text-primary hover:bg-primary/5"
          >
            その他の設定
          </button>
          {canAddExpense ? (
            <button
              type="button"
              onClick={() => setForm({ expense: null, teamKey: defaultTeamKey(null) })}
              className="rounded-lg border border-primary bg-white px-3 py-1.5 text-sm font-semibold text-primary hover:bg-primary/5"
            >
              ＋経費を追加
            </button>
          ) : null}
        </div>
      </div>

      <div className="mb-6 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <SummaryCard label="売上（税抜）" value={yen(total.revenue)} note={anyDraft ? "未発行あり" : undefined} />
        <SummaryCard label="人件費" value={yen(total.labor)} />
        <SummaryCard label="その他の経費" value={yen(total.expenses)} />
        <SummaryCard label="利益" value={yen(totalProfit)} note={`利益率 ${rate(totalProfit, total.revenue)}`} strong negative={totalProfit < 0} />
      </div>

      {rows.length === 0 ? (
        <p className="rounded-lg border border-border bg-white px-4 py-6 text-center text-sm text-muted">表示できるチームがありません。</p>
      ) : (
        <>
          {/* スマホ：チームごとのカード（横にはみ出さないように） */}
          <ul className="flex flex-col gap-2 sm:hidden" aria-label="チーム別の収支">
            {rows.map((r) => (
              <li key={r.key}>
                <button
                  type="button"
                  onClick={() => setOpenKey(r.key)}
                  className="w-full rounded-lg border border-border bg-white px-3 py-2.5 text-left active:bg-primary/5"
                >
                  <span className="flex items-start justify-between gap-2">
                    <span className="min-w-0">
                      <span className="font-semibold text-primary underline decoration-dotted underline-offset-2">{r.name}</span>
                      {r.hasDraft ? (
                        <span className="ml-1.5 whitespace-nowrap rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                          未発行あり
                        </span>
                      ) : null}
                    </span>
                    <span className={`shrink-0 text-right font-bold tabular-nums ${profitOf(r.profit) < 0 ? "text-red-600" : "text-primary"}`}>
                      {yen(profitOf(r.profit))}
                      <span className="block text-[10px] font-normal text-muted">利益 {rate(profitOf(r.profit), r.revenue)}</span>
                    </span>
                  </span>
                  <span className="mt-2 grid grid-cols-3 gap-1 text-[11px] text-muted">
                    <span>
                      売上
                      <span className="block text-xs text-foreground tabular-nums">{yen(r.revenue)}</span>
                    </span>
                    <span>
                      人件費
                      <span className="block text-xs text-foreground tabular-nums">{yen(r.labor)}</span>
                    </span>
                    <span>
                      経費
                      <span className="block text-xs text-foreground tabular-nums">{yen(r.expenses)}</span>
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto rounded-lg border border-border bg-white sm:block">
            <table className="w-full min-w-[32rem] text-sm">
              <thead>
                <tr className="border-b border-border bg-background text-xs text-muted">
                  <th className="px-3 py-2 text-left font-semibold">チーム</th>
                  <th className="px-3 py-2 text-right font-semibold">売上</th>
                  <th className="px-3 py-2 text-right font-semibold">人件費</th>
                  <th className="px-3 py-2 text-right font-semibold">経費</th>
                  <th className="px-3 py-2 text-right font-semibold">利益</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr
                    key={r.key}
                    onClick={() => setOpenKey(r.key)}
                    className="cursor-pointer border-b border-border last:border-0 hover:bg-primary/5"
                  >
                    <td className="px-3 py-2.5 font-semibold text-primary">
                      <span className="underline decoration-dotted underline-offset-2">{r.name}</span>
                      {r.hasDraft ? (
                        <span className="ml-1.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">未発行あり</span>
                      ) : null}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{yen(r.revenue)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{yen(r.labor)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{yen(r.expenses)}</td>
                    <td className={`px-3 py-2.5 text-right font-semibold tabular-nums ${profitOf(r.profit) < 0 ? "text-red-600" : ""}`}>
                      {yen(profitOf(r.profit))}
                      <span className="block text-[10px] font-normal text-muted">{rate(profitOf(r.profit), r.revenue)}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {settingsOpen ? (
        <FinanceSettings
          canEdit={canUseHq}
          deductions={deductions}
          includeSocialInsurance={includeSocialInsurance}
          fiscalStartMonth={fiscalStartMonth}
          onClose={() => setSettingsOpen(false)}
        />
      ) : null}

      {openRow ? (
        <DetailPanel
          row={openRow}
          detail={details[openRow.key]}
          deductions={deductions}
          periodLabel={periodLabel}
          staffTeamEdit={canUseHq && mode === "month" ? { month: targetMonth, teams } : null}
          allTeams={teams}
          staffSplits={(id) =>
            rows
              .map((r) => ({
                name: r.name,
                amount: details[r.key]?.staff.find((x) => x.staffUserId === id)?.amount ?? 0,
              }))
              .filter((x) => x.amount !== 0)
          }
          canAdd={openRow.key === HQ_KEY ? canUseHq : teams.some((t) => t.id === openRow.key)}
          onClose={() => setOpenKey(null)}
          onAdd={() => setForm({ expense: null, teamKey: defaultTeamKey(openRow.key) })}
          onEdit={(expense) => setForm({ expense, teamKey: openRow.key })}
        />
      ) : null}

      {form ? (
        <ExpenseForm
          expense={form.expense}
          initialTeamKey={form.teamKey}
          defaultDate={mode === "month" && targetMonth !== todayMonth ? `${targetMonth}-01` : undefined}
          teams={teams}
          canUseHq={canUseHq}
          presets={presets}
          onClose={() => setForm(null)}
        />
      ) : null}
    </div>
  );
}

function SummaryCard({
  label,
  value,
  note,
  strong,
  negative,
}: {
  label: string;
  value: string;
  note?: string;
  strong?: boolean;
  negative?: boolean;
}) {
  return (
    <div
      className={`flex flex-col justify-center rounded-lg border px-3 py-2.5 ${strong ? "border-primary/40 bg-primary/5" : "border-border bg-white"}`}
    >
      <p className="text-xs text-muted">{label}</p>
      <p className={`mt-0.5 text-base font-bold tabular-nums sm:text-lg ${negative ? "text-red-600" : "text-primary"}`}>{value}</p>
      {note ? <p className="text-[11px] text-muted">{note}</p> : null}
    </div>
  );
}

function DetailPanel({
  row,
  detail,
  deductions,
  periodLabel,
  staffTeamEdit,
  allTeams,
  staffSplits,
  canAdd,
  onClose,
  onAdd,
  onEdit,
}: {
  row: FinanceRow;
  detail: FinanceDetail | undefined;
  deductions: Deduction[];
  periodLabel: string;
  // 本部が月別で見ているときだけ、月給などを入れるチームを変えられる
  staffTeamEdit: { month: string; teams: TeamOption[] } | null;
  allTeams: TeamOption[];
  staffSplits: (staffUserId: string) => { name: string; amount: number }[];
  canAdd: boolean;
  onClose: () => void;
  onAdd: () => void;
  onEdit: (expense: Expense) => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [openExpense, setOpenExpense] = useState<Expense | null>(null);

  function remove(expense: Expense) {
    if (!confirm(`「${expense.name}」を削除しますか？`)) return;
    setError(null);
    startTransition(async () => {
      try {
        await deleteTeamExpenseAction(expense.id);
        router.refresh();
      } catch {
        setError("削除できませんでした。");
      }
    });
  }

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/30" onClick={onClose}>
      <aside
        className="flex h-full w-full max-w-md flex-col overflow-y-auto bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
        aria-label={`${row.name}の収支`}
      >
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-border bg-white px-4 pb-3 pt-[calc(0.75rem+env(safe-area-inset-top)*1.5)]">
          <div>
            <p className="text-xs text-muted">{periodLabel}</p>
            <h2 className="font-serif-jp text-lg font-bold text-primary">{row.name}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-10 w-10 items-center justify-center rounded-full text-base text-muted hover:bg-background"
            aria-label="閉じる"
          >
            ✕
          </button>
        </div>

        <div className="flex flex-col gap-5 px-4 py-4">
          <div className="grid grid-cols-2 gap-2 text-sm">
            <Stat label="売上" value={yen(row.revenue)} />
            <Stat label="人件費" value={yen(row.labor)} />
            <Stat label="その他の経費" value={yen(row.expenses)} />
            <Stat
              label={`利益（${rate(deductionsOf(row.profit, deductions).after, row.revenue)}）`}
              value={yen(deductionsOf(row.profit, deductions).after)}
              negative={deductionsOf(row.profit, deductions).after < 0}
            />
          </div>
          {deductions.length > 0 ? (
            <section aria-label="利益から引く項目">
              <ul className="flex flex-col divide-y divide-border rounded-lg border border-border text-sm">
                <li className="flex items-center justify-between gap-2 px-3 py-1.5 text-muted">
                  <span>引く前の利益</span>
                  <span className="tabular-nums">{yen(row.profit)}</span>
                </li>
                {deductionsOf(row.profit, deductions).items.map((d) => (
                  <li key={d.id} className="flex items-center justify-between gap-2 px-3 py-1.5">
                    <span className="min-w-0 truncate">
                      {d.name}（{percentLabel(d.rateBp)}）
                    </span>
                    <span className="shrink-0 tabular-nums">−{yen(d.amount)}</span>
                  </li>
                ))}
              </ul>
              {row.profit <= 0 ? <p className="mt-1 text-[11px] text-muted">利益が出ていないので引いていません。</p> : null}
            </section>
          ) : null}

          <Breakdown title="売上の内訳（依頼主）" items={detail?.clients ?? []} empty="この期間の請求書はありません。" />
          <StaffBreakdown staff={detail?.staff ?? []} edit={staffTeamEdit} teams={allTeams} splitsOf={staffSplits} />

          <section>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-sm font-bold text-primary">その他の経費</h3>
              {canAdd ? (
                <button type="button" onClick={onAdd} className="text-xs font-semibold text-primary underline">
                  ＋経費を追加
                </button>
              ) : null}
            </div>
            {error ? <p className="mb-2 text-xs text-red-600">{error}</p> : null}
            {(detail?.expenses ?? []).length === 0 ? (
              <p className="text-xs text-muted">まだ経費はありません。</p>
            ) : (
              <ul className="flex flex-col divide-y divide-border rounded-lg border border-border text-sm">
                {detail!.expenses.map((e) => (
                  <li key={e.id} className="flex items-center gap-2 pr-1">
                    <button
                      type="button"
                      onClick={() => setOpenExpense(e)}
                      aria-label={`${e.name}の詳細`}
                      className="flex min-w-0 flex-1 items-center justify-between gap-2 px-3 py-2 text-left hover:bg-primary/5"
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-semibold">
                          {e.name}
                          {e.attachments.length > 0 ? <span className="ml-1 text-xs font-normal text-muted">📎{e.attachments.length}</span> : null}
                        </span>
                        <span className="block text-[11px] text-muted">{e.date.slice(5).replace("-", "/")}</span>
                      </span>
                      <span className="shrink-0 font-semibold tabular-nums">{yen(e.amount)}</span>
                    </button>
                    {canAdd ? (
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => remove(e)}
                        aria-label={`${e.name}を削除`}
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                      >
                        ✕
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </aside>
      {openExpense ? (
        <ExpenseDetail
          expense={openExpense}
          canEdit={canAdd}
          onClose={() => setOpenExpense(null)}
          onEdit={() => {
            const e = openExpense;
            setOpenExpense(null);
            onEdit(e);
          }}
        />
      ) : null}
    </div>
  );
}

function Stat({ label, value, negative }: { label: string; value: string; negative?: boolean }) {
  return (
    <div className="rounded-lg bg-background px-3 py-2">
      <p className="text-[11px] text-muted">{label}</p>
      <p className={`font-bold tabular-nums ${negative ? "text-red-600" : "text-primary"}`}>{value}</p>
    </div>
  );
}

function monthLabel(month: string) {
  return `${Number(month.slice(0, 4))}年${Number(month.slice(5, 7))}月`;
}

// 人件費の内訳。月給・手当・有給など勤務に結びつかない分を入れるチームを、スタッフごとに決められる
// （その月から有効。次の月以降もそのまま使う）
function StaffBreakdown({
  staff,
  edit,
  teams,
  splitsOf,
}: {
  staff: FinanceDetail["staff"];
  edit: { month: string; teams: TeamOption[] } | null;
  teams: TeamOption[];
  // そのスタッフのこの期間の人件費が、どのチームにいくら入っているか
  splitsOf: (staffUserId: string) => { name: string; amount: number }[];
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const teamName = (target: string) => (target === HQ_KEY ? "本部" : (teams.find((t) => t.id === target)?.name ?? "チーム"));
  const settingLabel = (setting: StaffFinanceSettingView) =>
    setting && setting.target !== "auto" ? `${teamName(setting.target)}（${monthLabel(setting.fromMonth)}から）` : "自動（勤務から）";
  // 選び直すとこのチームから外れることがあるので、開いている人は一覧から引き直す（いなくなったら閉じる）
  const open = staff.find((s) => s.staffUserId === openId) ?? null;

  return (
    <section>
      <h3 className="mb-2 text-sm font-bold text-primary">人件費の内訳（スタッフ）</h3>
      {staff.length === 0 ? (
        <p className="text-xs text-muted">この期間の給料明細・請求書はありません。</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border rounded-lg border border-border text-sm">
          {staff.map((it) => (
            <li key={it.staffUserId}>
              <button
                type="button"
                onClick={() => setOpenId(it.staffUserId)}
                aria-label={`${it.name}の人件費の詳細`}
                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-primary/5"
              >
                <span className="min-w-0">
                  <span className="block truncate">
                    {it.name}
                    {it.viaInvoice ? <span className="ml-1 text-[10px] text-muted">（請求書）</span> : null}
                    {it.draft ? <span className="ml-1 text-[10px] text-amber-700">（未発行あり）</span> : null}
                  </span>
                  {it.socialInsurance > 0 ? (
                    <span className="block truncate text-[11px] text-muted">うち会社負担の社会保険料 {yen(it.socialInsurance)}</span>
                  ) : null}
                </span>
                <span className="shrink-0 tabular-nums">{yen(it.amount)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {open ? (
        <StaffDetail
          staff={open}
          edit={edit}
          splits={splitsOf(open.staffUserId)}
          settingLabel={settingLabel(open.setting)}
          onClose={() => setOpenId(null)}
        />
      ) : null}
    </section>
  );
}

type StaffFinanceSettingView = FinanceDetail["staff"][number]["setting"];

// スタッフの人件費の詳細（内訳の行を押すと開く）。チームごとの内訳と、月給などを入れるチームの変更
function StaffDetail({
  staff,
  edit,
  splits,
  settingLabel,
  onClose,
}: {
  staff: FinanceDetail["staff"][number];
  edit: { month: string; teams: TeamOption[] } | null;
  splits: { name: string; amount: number }[];
  settingLabel: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function change(target: string) {
    if (!edit) return;
    setError(null);
    startTransition(async () => {
      try {
        await setStaffFinanceTeamAction(staff.staffUserId, edit.month, target);
        router.refresh();
      } catch {
        setError("変えられませんでした。");
      }
    });
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center"
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      <div
        role="dialog"
        aria-label="人件費の詳細"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-md flex-col overflow-y-auto rounded-t-2xl bg-white p-5 sm:rounded-2xl"
      >
        <span className="self-start rounded bg-primary/10 px-2 py-0.5 text-xs font-semibold text-primary">
          人件費{staff.viaInvoice ? "（請求書）" : ""}
        </span>
        <p className="mt-3 text-lg font-bold break-words">{staff.name}</p>
        {splits.length > 0 ? (
          <ul className="mt-3 flex flex-col divide-y divide-border rounded-lg border border-border text-sm">
            {splits.map((sp) => (
              <li key={sp.name} className="flex items-center justify-between gap-2 px-3 py-1.5">
                <span className="min-w-0 truncate">{sp.name}</span>
                <span className="shrink-0 tabular-nums">{yen(sp.amount)}</span>
              </li>
            ))}
          </ul>
        ) : null}

        <div className="mt-4">
          <p className="text-xs font-semibold text-muted">月給・手当・有給など（勤務に結びつかない分）を入れるチーム</p>
          {edit ? (
            <>
              <select
                aria-label={`${staff.name}の月給などのチーム`}
                disabled={pending}
                value={staff.setting?.target ?? "auto"}
                onChange={(e) => change(e.target.value)}
                className={`${INPUT} mt-1`}
              >
                <option value="auto">自動（勤務がいちばん多いチーム）</option>
                {edit.teams.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
                <option value={HQ_KEY}>本部</option>
              </select>
              <p className="mt-1 text-[11px] text-muted">
                今：{settingLabel}。変えると{monthLabel(edit.month)}
                から変わり、次の月以降もそのまま使います（前の月は変わりません）。
              </p>
            </>
          ) : (
            <p className="mt-1 text-sm">{settingLabel}</p>
          )}
          {error ? <p className="mt-1 text-xs text-red-600">{error}</p> : null}
        </div>

        <div className="mt-5 flex justify-end">
          <button type="button" onClick={onClose} className="rounded-lg border border-border px-4 py-2 text-sm">
            閉じる
          </button>
        </div>
      </div>
    </div>
  );
}

function Breakdown({ title, items, empty }: { title: string; items: { name: string; amount: number; draft: boolean }[]; empty: string }) {
  return (
    <section>
      <h3 className="mb-2 text-sm font-bold text-primary">{title}</h3>
      {items.length === 0 ? (
        <p className="text-xs text-muted">{empty}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border rounded-lg border border-border text-sm">
          {items.map((it) => (
            <li key={it.name} className="flex items-center justify-between gap-2 px-3 py-1.5">
              <span className="min-w-0 truncate">
                {it.name}
                {it.draft ? <span className="ml-1 text-[10px] text-amber-700">（未発行あり）</span> : null}
              </span>
              <span className="shrink-0 tabular-nums">{yen(it.amount)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function todayString() {
  const d = new Date(Date.now() + 9 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}

// ラベル（薄い色）の中に入れるので、入力した文字の色・太さは入力欄側で決める
const INPUT = "w-full rounded-lg border border-border bg-white px-3 py-2 text-sm font-normal text-foreground";

// 経費の詳細（一覧の行を押すと開く）。ここから「直す」
function ExpenseDetail({ expense, canEdit, onClose, onEdit }: { expense: Expense; canEdit: boolean; onClose: () => void; onEdit: () => void }) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center"
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      <div
        role="dialog"
        aria-label="経費の詳細"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-md flex-col overflow-y-auto rounded-t-2xl bg-white p-5 sm:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-2">
          <span className="rounded bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700">経費</span>
          <span className="text-xs text-muted">{expense.date.replaceAll("-", "/")}</span>
        </div>
        <p className="mt-3 text-lg font-bold break-words">{expense.name}</p>
        <p className="text-2xl font-bold tabular-nums text-red-700">−{yen(expense.amount)}</p>
        {expense.memo ? <p className="mt-3 whitespace-pre-wrap text-sm text-foreground/80">{expense.memo}</p> : null}
        <NoteAttachmentList attachments={expense.attachments.map(noteAttachmentView)} />
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-border px-4 py-2 text-sm">
            閉じる
          </button>
          {canEdit ? (
            <button type="button" onClick={onEdit} className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white">
              直す
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function ExpenseForm({
  expense,
  initialTeamKey,
  defaultDate,
  teams,
  canUseHq,
  presets,
  onClose,
}: {
  expense: Expense | null;
  initialTeamKey: string;
  defaultDate?: string;
  teams: TeamOption[];
  canUseHq: boolean;
  presets: Preset[];
  onClose: () => void;
}) {
  const router = useRouter();
  const [presetPending, startPresetTransition] = useTransition();
  const [date, setDate] = useState(expense?.date ?? defaultDate ?? todayString());
  const [name, setName] = useState(expense?.name ?? "");
  const [amount, setAmount] = useState(expense ? String(expense.amount) : "");
  const [teamKey, setTeamKey] = useState(initialTeamKey);
  const [memo, setMemo] = useState(expense?.memo ?? "");
  const [kept, setKept] = useState(expense?.attachments ?? []);
  const [added, setAdded] = useState<NoteAttachmentInput[]>([]);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const amountValue = Number(amount.replace(/[,，円¥]/g, ""));
  // よく使う項目は、選んでいるチーム（または本部）の分だけ出す
  const teamPresets = presets.filter((p) => (p.teamId ?? HQ_KEY) === teamKey);
  const canSavePreset =
    name.trim() !== "" &&
    Number.isFinite(amountValue) &&
    amountValue > 0 &&
    !teamPresets.some((p) => p.name === name.trim() && p.amount === amountValue);

  function presetAction(run: () => Promise<void>) {
    setError(null);
    startPresetTransition(async () => {
      try {
        await run();
        router.refresh();
      } catch {
        setError("よく使う項目を保存できませんでした。");
      }
    });
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const value = Number(amount.replace(/[,，円¥]/g, ""));
    if (!name.trim()) return setError("名前を入れてください。");
    if (!Number.isFinite(value) || value <= 0) return setError("金額を入れてください。");
    setError(null);
    const input = {
      date,
      name,
      amount: value,
      teamId: teamKey === HQ_KEY ? null : teamKey,
      memo,
      attachments: added,
    };
    startTransition(async () => {
      try {
        if (expense)
          await updateTeamExpenseAction(expense.id, {
            ...input,
            keepAttachmentIds: kept.map((a) => a.id),
          });
        else await createTeamExpenseAction(input);
        router.refresh();
        onClose();
      } catch {
        setError("保存できませんでした。");
      }
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose}>
      <form
        onSubmit={submit}
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-md flex-col overflow-y-auto rounded-t-2xl bg-white p-4 pb-0 sm:rounded-2xl"
        aria-label={expense ? "経費を直す" : "経費を追加"}
      >
        <h2 className="mb-3 font-serif-jp text-lg font-bold text-primary">{expense ? "経費を直す" : "経費を追加"}</h2>
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs font-semibold text-muted">
              日付
              <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} className={`${INPUT} mt-1`} />
            </label>
            <label className="text-xs font-semibold text-muted">
              金額（円）
              <input
                inputMode="numeric"
                required
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="3000"
                className={`${INPUT} mt-1 text-right tabular-nums`}
              />
            </label>
          </div>
          <label className="text-xs font-semibold text-muted">
            チーム
            <select value={teamKey} onChange={(e) => setTeamKey(e.target.value)} className={`${INPUT} mt-1`}>
              {teams.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
              {canUseHq ? <option value={HQ_KEY}>本部（チームなし）</option> : null}
            </select>
          </label>
          {teamPresets.length > 0 ? (
            <div className="text-xs font-semibold text-muted">
              よく使う項目
              <div className="mt-1 flex flex-wrap gap-1.5">
                {teamPresets.map((p) => {
                  const selected = name.trim() === p.name && amountValue === p.amount;
                  return (
                    <span
                      key={p.id}
                      className={`flex items-center rounded-lg border text-sm font-normal ${selected ? "border-primary bg-primary/5 text-primary" : "border-border text-foreground"}`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setName(p.name);
                          setAmount(String(p.amount));
                        }}
                        className="py-1 pl-2.5 pr-1"
                      >
                        {selected ? "✓ " : ""}
                        {p.name} <span className="text-muted tabular-nums">{yen(p.amount)}</span>
                      </button>
                      <button
                        type="button"
                        disabled={presetPending}
                        aria-label={`よく使う項目から${p.name}を外す`}
                        onClick={() => presetAction(() => deleteExpensePresetAction(p.id))}
                        className="px-1.5 py-1 text-muted hover:text-red-600 disabled:opacity-50"
                      >
                        ✕
                      </button>
                    </span>
                  );
                })}
              </div>
            </div>
          ) : null}
          <label className="text-xs font-semibold text-muted">
            名前
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例：駐車場代"
              maxLength={100}
              className={`${INPUT} mt-1`}
            />
          </label>
          {canSavePreset ? (
            <button
              type="button"
              disabled={presetPending}
              onClick={() =>
                presetAction(() =>
                  addExpensePresetAction({
                    teamId: teamKey === HQ_KEY ? null : teamKey,
                    name: name.trim(),
                    amount: amountValue,
                  }),
                )
              }
              className="-mt-1 self-start text-xs font-semibold text-primary disabled:opacity-50"
            >
              ＋この名前と金額を「よく使う項目」に保存
            </button>
          ) : null}
          <div className="text-xs font-semibold text-muted">
            写真（なくてもOK）
            {kept.length > 0 ? (
              <ul className="mt-1 flex flex-col gap-1">
                {kept.map((a) => (
                  <li key={a.id} className="flex items-center justify-between gap-2 rounded-lg bg-background px-2 py-1 font-normal">
                    <span className="truncate">
                      {a.contentType === "application/pdf" ? "📄" : "🖼️"} {a.fileName}
                    </span>
                    <button
                      type="button"
                      aria-label={`${a.fileName}を外す`}
                      onClick={() => setKept(kept.filter((k) => k.id !== a.id))}
                      className="shrink-0 text-muted hover:text-red-600"
                    >
                      ✕
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            {kept.length < 5 ? <NoteAttachmentPicker value={added} onChange={setAdded} onUploadingChange={setUploading} /> : null}
          </div>
          <label className="text-xs font-semibold text-muted">
            メモ（なくてもOK）
            <textarea value={memo} onChange={(e) => setMemo(e.target.value)} rows={2} maxLength={1000} className={`${INPUT} mt-1`} />
          </label>
          {error ? <p className="text-xs text-red-600">{error}</p> : null}
        </div>
        <div className="sticky bottom-0 -mx-4 mt-4 flex justify-end gap-2 border-t border-border bg-white px-4 py-3">
          <button type="button" onClick={onClose} className="rounded-lg px-3 py-2 text-sm text-muted">
            やめる
          </button>
          <button
            type="submit"
            disabled={pending || uploading}
            className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
          >
            {pending ? "保存中…" : "保存する"}
          </button>
        </div>
      </form>
    </div>
  );
}

// 利益から◯％を引く項目の設定（本部の管理者だけ）。会社ごとに名前と率を決める
function FinanceSettings({
  canEdit,
  deductions,
  includeSocialInsurance,
  fiscalStartMonth,
  onClose,
}: {
  canEdit: boolean;
  deductions: Deduction[];
  includeSocialInsurance: boolean;
  fiscalStartMonth: number;
  onClose: () => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [startMonth, setStartMonth] = useState(fiscalStartMonth);
  // 押したらすぐチェックを変える（保存して数字を読み直すまで待たせない）
  const [insuranceOn, setInsuranceOn] = useState(includeSocialInsurance);
  const [name, setName] = useState("");
  const [percent, setPercent] = useState("");
  const [error, setError] = useState<string | null>(null);

  function run(task: () => Promise<void>, failed: string) {
    setError(null);
    startTransition(async () => {
      try {
        await task();
        router.refresh();
      } catch {
        setError(failed);
      }
    });
  }

  function add(e: React.FormEvent) {
    e.preventDefault();
    const value = Number(percent.replace(/[％%\s]/g, ""));
    if (!name.trim()) return setError("名前を入れてください。");
    if (!Number.isFinite(value) || value <= 0 || value > 100) return setError("率は0より大きく100以下で入れてください。");
    run(async () => {
      await addProfitDeductionAction({ name, percent: value });
      setName("");
      setPercent("");
    }, "追加できませんでした。");
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose}>
      <div
        role="dialog"
        aria-label="その他の設定"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-md flex-col overflow-y-auto rounded-t-2xl bg-white p-5 sm:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-2">
          <h2 className="font-serif-jp text-lg font-bold text-primary">その他の設定</h2>
          <button
            type="button"
            onClick={onClose}
            className="-mr-2 -mt-2 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-base text-muted hover:bg-background"
            aria-label="閉じる"
          >
            ✕
          </button>
        </div>
        <p className="mt-2 text-xs text-muted">
          売上は依頼主への請求書（税抜・下書きを含む）、人件費は給料明細の支給合計と受け取ったスタッフの請求書（税抜）です。
        </p>

        <h3 className="mt-5 text-sm font-bold text-primary">年度初め</h3>
        {canEdit ? (
          <label className="mt-2 flex items-center gap-2 text-sm">
            年度初め
            <select
              value={startMonth}
              disabled={pending}
              onChange={(e) => {
                const value = Number(e.target.value);
                const before = startMonth;
                setStartMonth(value);
                run(async () => {
                  try {
                    await setFinanceFiscalStartMonthAction(value);
                  } catch (err) {
                    setStartMonth(before);
                    throw err;
                  }
                }, "変えられませんでした。");
              }}
              className="rounded-lg border border-border bg-white px-2 py-1 text-sm"
              data-testid="fiscal-start-month"
            >
              {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                <option key={m} value={m}>
                  {m}月
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p className="mt-1 text-sm">{fiscalStartMonth}月</p>
        )}
        <p className="mt-1 text-[11px] text-muted">
          「年間」は年度初めの月から12か月で集計します（例：4月なら4月〜翌3月を「2026年度」として出します）。
        </p>

        <h3 className="mt-5 text-sm font-bold text-primary">会社負担の社会保険料</h3>
        {canEdit ? (
          <label className="mt-2 flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={insuranceOn}
              disabled={pending}
              onChange={(e) => {
                const enabled = e.target.checked;
                setInsuranceOn(enabled);
                run(async () => {
                  try {
                    await setFinanceSocialInsuranceAction(enabled);
                  } catch (err) {
                    setInsuranceOn(!enabled);
                    throw err;
                  }
                }, "変えられませんでした。");
              }}
            />
            会社負担の社会保険料を人件費に入れる
          </label>
        ) : (
          <p className="mt-1 text-sm">{includeSocialInsurance ? "人件費に入れています" : "人件費に入れていません"}</p>
        )}
        <p className="mt-1 text-[11px] text-muted">
          入れると、給料明細の社会保険料・厚生年金の控除と同じ額を足します（雇用保険などは入らない概算です）。業務委託の請求書には足しません。
        </p>

        <h3 className="mt-5 text-sm font-bold text-primary">利益から引く項目</h3>
        <p className="mt-1 text-[11px] text-muted">
          積立や本部への納付など、決まった割合を引いた額を「利益」として出します。チームごとの利益から引き、赤字のチームからは引きません。
        </p>
        {deductions.length > 0 ? (
          <ul className="mt-3 flex flex-col divide-y divide-border rounded-lg border border-border text-sm">
            {deductions.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-2 py-1 pr-1 pl-3">
                <span className="min-w-0 truncate">{d.name}</span>
                <span className="ml-auto shrink-0 tabular-nums">{percentLabel(d.rateBp)}</span>
                {canEdit ? (
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => run(() => deleteProfitDeductionAction(d.id), "外せませんでした。")}
                    aria-label={`${d.name}を外す`}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                  >
                    ✕
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-xs text-muted">ありません。</p>
        )}
        {canEdit ? (
          <form onSubmit={add} className="mt-3 flex items-end gap-2" aria-label="利益から引く項目を追加">
            <label className="min-w-0 flex-1 text-xs font-semibold text-muted">
              名前
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="例：積立" maxLength={50} className={`${INPUT} mt-1`} />
            </label>
            <label className="w-24 text-xs font-semibold text-muted">
              率（％）
              <input value={percent} onChange={(e) => setPercent(e.target.value)} inputMode="decimal" placeholder="10" className={`${INPUT} mt-1`} />
            </label>
            <button
              type="submit"
              disabled={pending}
              className="shrink-0 rounded-lg bg-primary px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
            >
              追加
            </button>
          </form>
        ) : null}
        {error ? <p className="mt-2 text-xs text-red-600">{error}</p> : null}
      </div>
    </div>
  );
}
