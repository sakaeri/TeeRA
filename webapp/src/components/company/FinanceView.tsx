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
  setStaffFinanceTeamAction,
  updateTeamExpenseAction,
} from "@/app/company/finance/actions";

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
  todayMonth,
  minMonth,
  rows,
  details,
  teams,
  canUseHq,
}: {
  mode: "month" | "year";
  targetMonth: string;
  todayMonth: string;
  minMonth: string | null;
  rows: FinanceRow[];
  details: Record<string, FinanceDetail>;
  teams: TeamOption[];
  canUseHq: boolean;
}) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [form, setForm] = useState<{ expense: Expense | null; teamKey: string } | null>(null);
  const year = Number(targetMonth.slice(0, 4));
  const month = Number(targetMonth.slice(5, 7));

  const total = rows.reduce(
    (s, r) => ({ revenue: s.revenue + r.revenue, labor: s.labor + r.labor, expenses: s.expenses + r.expenses, profit: s.profit + r.profit }),
    { revenue: 0, labor: 0, expenses: 0, profit: 0 },
  );
  const anyDraft = rows.some((r) => r.hasDraft);
  const openRow = rows.find((r) => r.key === openKey) ?? null;
  const periodLabel = mode === "year" ? `${year}年` : `${year}年${month}月`;

  const prevHref = mode === "year" ? `/company/finance?year=${year - 1}` : `/company/finance?month=${addMonths(targetMonth, -1)}`;
  const nextHref = mode === "year" ? `/company/finance?year=${year + 1}` : `/company/finance?month=${addMonths(targetMonth, 1)}`;
  const prevDisabled = minMonth !== null && (mode === "year" ? year - 1 < Number(minMonth.slice(0, 4)) : targetMonth <= minMonth);
  const monthHref = `/company/finance?month=${todayMonth.startsWith(`${year}-`) ? todayMonth : `${year}-12`}`;
  const canAddExpense = canUseHq || teams.length > 0;
  const defaultTeamKey = (key: string | null) => (key && key !== HQ_KEY ? key : canUseHq ? HQ_KEY : teams[0]?.id ?? HQ_KEY);

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex rounded-lg border border-border bg-white p-0.5 text-sm">
          <Link
            href={monthHref}
            className={`rounded-md px-3 py-1 font-semibold ${mode === "month" ? "bg-primary text-white" : "text-muted"}`}
          >
            月別
          </Link>
          <Link
            href={`/company/finance?year=${year}`}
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
            <Link href={prevHref} aria-label={mode === "year" ? "前の年" : "前の月"} className={NAV_BUTTON}>
              <Chevron dir="left" />
            </Link>
          )}
          <span className="px-2 font-serif-jp text-base font-bold whitespace-nowrap">{periodLabel}</span>
          <Link href={nextHref} aria-label={mode === "year" ? "次の年" : "次の月"} className={NAV_BUTTON}>
            <Chevron dir="right" />
          </Link>
        </div>
        {canAddExpense ? (
          <button
            type="button"
            onClick={() => setForm({ expense: null, teamKey: defaultTeamKey(null) })}
            className="rounded-lg border border-primary bg-white px-3 py-1.5 text-sm font-semibold text-primary hover:bg-primary/5"
          >
            ＋経費を追加
          </button>
        ) : (
          <span />
        )}
      </div>

      <div className="mb-6 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <SummaryCard label="売上（税抜）" value={yen(total.revenue)} note={anyDraft ? "未発行あり" : undefined} />
        <SummaryCard label="人件費" value={yen(total.labor)} />
        <SummaryCard label="その他の経費" value={yen(total.expenses)} />
        <SummaryCard
          label="利益"
          value={yen(total.profit)}
          note={`利益率 ${rate(total.profit, total.revenue)}`}
          strong
          negative={total.profit < 0}
        />
      </div>

      {rows.length === 0 ? (
        <p className="rounded-lg border border-border bg-white px-4 py-6 text-center text-sm text-muted">表示できるチームがありません。</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border bg-white">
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
                  <td className={`px-3 py-2.5 text-right font-semibold tabular-nums ${r.profit < 0 ? "text-red-600" : ""}`}>
                    {yen(r.profit)}
                    <span className="block text-[10px] font-normal text-muted">{rate(r.profit, r.revenue)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-xs text-muted">
        売上は依頼主への請求書（税抜・下書きを含む）、人件費は給料明細の支給合計と受け取ったスタッフの請求書（税抜）です。
        会社が負担する社会保険料は含みません。
      </p>

      {openRow ? (
        <DetailPanel
          row={openRow}
          detail={details[openRow.key]}
          periodLabel={periodLabel}
          staffTeamEdit={canUseHq && mode === "month" ? { month: targetMonth, teams } : null}
          allTeams={teams}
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
          onClose={() => setForm(null)}
        />
      ) : null}
    </div>
  );
}

function SummaryCard({ label, value, note, strong, negative }: { label: string; value: string; note?: string; strong?: boolean; negative?: boolean }) {
  return (
    <div className={`rounded-lg border px-3 py-2.5 ${strong ? "border-primary/40 bg-primary/5" : "border-border bg-white"}`}>
      <p className="text-xs text-muted">{label}</p>
      <p className={`mt-0.5 text-lg font-bold tabular-nums ${negative ? "text-red-600" : "text-primary"}`}>{value}</p>
      {note ? <p className="text-[11px] text-muted">{note}</p> : null}
    </div>
  );
}

function DetailPanel({
  row,
  detail,
  periodLabel,
  staffTeamEdit,
  allTeams,
  canAdd,
  onClose,
  onAdd,
  onEdit,
}: {
  row: FinanceRow;
  detail: FinanceDetail | undefined;
  periodLabel: string;
  // 本部が月別で見ているときだけ、月給などを入れるチームを変えられる
  staffTeamEdit: { month: string; teams: TeamOption[] } | null;
  allTeams: TeamOption[];
  canAdd: boolean;
  onClose: () => void;
  onAdd: () => void;
  onEdit: (expense: Expense) => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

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
        <div className="sticky top-0 flex items-center justify-between border-b border-border bg-white px-4 py-3">
          <div>
            <p className="text-xs text-muted">{periodLabel}</p>
            <h2 className="font-serif-jp text-lg font-bold text-primary">{row.name}</h2>
          </div>
          <button type="button" onClick={onClose} className="rounded-full px-2 py-1 text-sm text-muted hover:bg-background" aria-label="閉じる">
            ✕
          </button>
        </div>

        <div className="flex flex-col gap-5 px-4 py-4">
          <div className="grid grid-cols-2 gap-2 text-sm">
            <Stat label="売上" value={yen(row.revenue)} />
            <Stat label="人件費" value={yen(row.labor)} />
            <Stat label="その他の経費" value={yen(row.expenses)} />
            <Stat label={`利益（${rate(row.profit, row.revenue)}）`} value={yen(row.profit)} negative={row.profit < 0} />
          </div>

          <Breakdown title="売上の内訳（依頼主）" items={detail?.clients ?? []} empty="この期間の請求書はありません。" />
          <StaffBreakdown staff={detail?.staff ?? []} edit={staffTeamEdit} teams={allTeams} />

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
              <ul className="flex flex-col gap-2">
                {detail!.expenses.map((e) => (
                  <li key={e.id} className="rounded-lg border border-border px-3 py-2 text-sm">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs text-muted">{e.date.replaceAll("-", "/")}</p>
                        <p className="font-semibold break-words">{e.name}</p>
                      </div>
                      <p className="shrink-0 font-semibold tabular-nums">{yen(e.amount)}</p>
                    </div>
                    {e.memo ? <p className="mt-1 whitespace-pre-wrap text-xs text-muted">{e.memo}</p> : null}
                    <NoteAttachmentList attachments={e.attachments.map(noteAttachmentView)} />
                    {canAdd ? (
                      <div className="mt-1.5 flex justify-end gap-3 text-xs">
                        <button type="button" onClick={() => onEdit(e)} className="font-semibold text-primary underline">
                          直す
                        </button>
                        <button type="button" disabled={pending} onClick={() => remove(e)} className="text-red-600 underline disabled:opacity-50">
                          削除
                        </button>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </aside>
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
}: {
  staff: FinanceDetail["staff"];
  edit: { month: string; teams: TeamOption[] } | null;
  teams: TeamOption[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const teamName = (target: string) =>
    target === HQ_KEY ? "本部" : target === "auto" ? "自動" : (teams.find((t) => t.id === target)?.name ?? "チーム");

  function change(staffUserId: string, target: string) {
    if (!edit) return;
    setError(null);
    startTransition(async () => {
      try {
        await setStaffFinanceTeamAction(staffUserId, edit.month, target);
        router.refresh();
      } catch {
        setError("変えられませんでした。");
      }
    });
  }

  return (
    <section>
      <h3 className="mb-1 text-sm font-bold text-primary">人件費の内訳（スタッフ）</h3>
      {edit ? (
        <p className="mb-2 text-[11px] text-muted">
          月給・手当・有給など勤務に結びつかない分を入れるチームを選べます。{monthLabel(edit.month)}から変わり、次の月以降もそのまま使います。
        </p>
      ) : null}
      {error ? <p className="mb-2 text-xs text-red-600">{error}</p> : null}
      {staff.length === 0 ? (
        <p className="text-xs text-muted">この期間の給料明細・請求書はありません。</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border rounded-lg border border-border text-sm">
          {staff.map((it) => (
            <li key={it.staffUserId} className="px-3 py-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate">
                  {it.name}
                  {it.viaInvoice ? <span className="ml-1 text-[10px] text-muted">（請求書）</span> : null}
                  {it.draft ? <span className="ml-1 text-[10px] text-amber-700">（未発行あり）</span> : null}
                </span>
                <span className="shrink-0 tabular-nums">{yen(it.amount)}</span>
              </div>
              {edit ? (
                <label className="mt-1 flex items-center gap-1.5 text-[11px] text-muted">
                  月給などのチーム
                  <select
                    aria-label={`${it.name}の月給などのチーム`}
                    disabled={pending}
                    value={it.setting?.target ?? "auto"}
                    onChange={(e) => change(it.staffUserId, e.target.value)}
                    className="rounded border border-border bg-white px-1.5 py-0.5 text-[11px] text-foreground"
                  >
                    <option value="auto">自動（勤務がいちばん多いチーム）</option>
                    {edit.teams.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                    <option value={HQ_KEY}>本部</option>
                  </select>
                  {it.setting && it.setting.target !== "auto" ? <span>（{monthLabel(it.setting.fromMonth)}から）</span> : null}
                </label>
              ) : it.setting && it.setting.target !== "auto" ? (
                <p className="mt-0.5 text-[11px] text-muted">
                  月給などのチーム：{teamName(it.setting.target)}（{monthLabel(it.setting.fromMonth)}から）
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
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

const INPUT = "w-full rounded-lg border border-border bg-white px-3 py-2 text-sm";

function ExpenseForm({
  expense,
  initialTeamKey,
  defaultDate,
  teams,
  canUseHq,
  onClose,
}: {
  expense: Expense | null;
  initialTeamKey: string;
  defaultDate?: string;
  teams: TeamOption[];
  canUseHq: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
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

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const value = Number(amount.replace(/[,，円¥]/g, ""));
    if (!name.trim()) return setError("名前を入れてください。");
    if (!Number.isFinite(value) || value <= 0) return setError("金額を入れてください。");
    setError(null);
    const input = { date, name, amount: value, teamId: teamKey === HQ_KEY ? null : teamKey, memo, attachments: added };
    startTransition(async () => {
      try {
        if (expense) await updateTeamExpenseAction(expense.id, { ...input, keepAttachmentIds: kept.map((a) => a.id) });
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
            名前
            <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="例：駐車場代" maxLength={100} className={`${INPUT} mt-1`} />
          </label>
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
            {kept.length < 5 ? (
              <NoteAttachmentPicker value={added} onChange={setAdded} onUploadingChange={setUploading} />
            ) : null}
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
