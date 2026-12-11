"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { InfoPopupButton } from "@/components/InfoPopupButton";
import { createAllowanceAction, setAllowanceArchivedAction, updateAllowanceAction } from "@/app/company/allowanceActions";

export type AllowanceRow = {
  id: string;
  name: string;
  // SHIFT＝勤務に付ける／INVOICE＝業務委託スタッフが請求書で選ぶ
  usage?: "SHIFT" | "INVOICE";
  amountType: "FIXED" | "VARIABLE";
  staffAmount: number | null;
  // 給料から引くもの（食堂の利用など）
  isDeduction?: boolean;
  billToClient: boolean;
  clientAmount: number | null;
  staffCanReport: boolean;
  workplaceKeys: string[];
  staffUserIds: string[];
  archived: boolean;
};

// 「使う勤務先」「対象のスタッフ」の選択肢（自社は INHOUSE として足す）
export type AllowanceTargets = {
  workplaces: { key: string; name: string }[];
  staff: { userId: string; name: string }[];
};

const INHOUSE = "INHOUSE";

// 入力欄の見出し（薄い色だと見落とすので、本文の色で少し太く）
const fieldLabel = "text-xs font-semibold text-foreground";

// 2つから選ぶ切り替え（選んだ方が白く浮く）
function Segmented<T extends string | boolean>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="grid grid-cols-2 gap-1 rounded-lg bg-gray-200/60 p-1 text-xs">
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={`rounded-md px-2 py-1.5 font-semibold ${value === o.value ? "bg-white text-primary shadow-sm" : "text-muted"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const yen = (n: number) => `${n.toLocaleString()}円`;

export function allowanceSummary(a: AllowanceRow) {
  const amount = a.amountType === "VARIABLE" ? "金額は毎回入れる" : yen(a.staffAmount ?? 0);
  if (a.usage === "INVOICE") {
    const price = a.amountType === "VARIABLE" ? "金額はスタッフが入れる" : `1つ${yen(a.staffAmount ?? 0)}`;
    return `${a.isDeduction ? "請求から引く" : "請求に足す"}・${price}・スタッフが数量を入れる`;
  }
  if (a.isDeduction) {
    const clientBill = a.billToClient
      ? a.amountType === "FIXED" && a.clientAmount != null && a.clientAmount !== a.staffAmount
        ? `依頼主の請求書からも1回${yen(a.clientAmount)}引く`
        : "依頼主の請求書からも引く"
      : "";
    return [`給料から引く・1回${amount}`, clientBill, a.staffCanReport ? "スタッフも報告で選べる" : "会社だけが付ける"].filter(Boolean).join("・");
  }
  const bill = a.billToClient
    ? a.amountType === "FIXED" && a.clientAmount != null && a.clientAmount !== a.staffAmount
      ? `依頼主に${yen(a.clientAmount)}を請求`
      : "依頼主にも請求"
    : "依頼主には請求しない";
  return `${amount}・${bill}・${a.staffCanReport ? "スタッフも報告で選べる" : "会社だけが付ける"}`;
}

// 使う勤務先・対象のスタッフ（「すべて」の時は出さない）
function allowanceScopeSummary(a: AllowanceRow, targets: AllowanceTargets) {
  const names = (keys: string[], list: { id: string; name: string }[]) => {
    const found = keys.map((k) => list.find((x) => x.id === k)?.name).filter(Boolean) as string[];
    return found.length > 3 ? `${found.slice(0, 3).join("・")} ほか${found.length - 3}` : found.join("・");
  };
  const parts: string[] = [];
  if (a.workplaceKeys.length > 0) {
    parts.push(`勤務先：${names(a.workplaceKeys, [{ id: INHOUSE, name: "自社" }, ...targets.workplaces.map((w) => ({ id: w.key, name: w.name }))])}`);
  }
  if (a.staffUserIds.length > 0) parts.push(`スタッフ：${names(a.staffUserIds, targets.staff.map((st) => ({ id: st.userId, name: st.name })))}`);
  return parts.join("　");
}

type FormState = {
  usage: "SHIFT" | "INVOICE";
  isDeduction: boolean;
  name: string;
  amountType: "FIXED" | "VARIABLE";
  staffAmount: string;
  billToClient: boolean;
  clientAmount: string;
  staffCanReport: boolean;
  // 空＝すべて
  workplaceKeys: string[];
  staffUserIds: string[];
  workplaceAll: boolean;
  staffAll: boolean;
};

const EMPTY: FormState = {
  usage: "SHIFT",
  isDeduction: false,
  name: "",
  amountType: "FIXED",
  staffAmount: "",
  billToClient: false,
  clientAmount: "",
  staffCanReport: true,
  workplaceKeys: [],
  staffUserIds: [],
  workplaceAll: true,
  staffAll: true,
};

// 設定＞手当：名前は自由に作れる。決まった金額か毎回入れるか・依頼主にも請求するか・スタッフも選べるかを決める
export function AllowancesSettings({ allowances, targets }: { allowances: AllowanceRow[]; targets: AllowanceTargets }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const active = allowances.filter((a) => !a.archived);
  const archived = allowances.filter((a) => a.archived);

  function open(a: AllowanceRow | null) {
    setError(null);
    setEditing(a ? a.id : "new");
    setForm(
      a
        ? {
            usage: a.usage ?? "SHIFT",
            isDeduction: Boolean(a.isDeduction),
            name: a.name,
            amountType: a.amountType,
            staffAmount: a.staffAmount != null ? String(a.staffAmount) : "",
            billToClient: a.billToClient,
            clientAmount: a.clientAmount != null ? String(a.clientAmount) : "",
            staffCanReport: a.staffCanReport,
            workplaceKeys: a.workplaceKeys,
            staffUserIds: a.staffUserIds,
            workplaceAll: a.workplaceKeys.length === 0,
            staffAll: a.staffUserIds.length === 0,
          }
        : EMPTY,
    );
  }

  function save() {
    setError(null);
    const invoice = form.usage === "INVOICE";
    const input = {
      usage: form.usage,
      isDeduction: form.isDeduction,
      name: form.name,
      amountType: form.amountType,
      staffAmount: form.amountType === "FIXED" ? Number(form.staffAmount) : null,
      billToClient: form.billToClient,
      clientAmount: form.amountType === "FIXED" && form.billToClient && form.clientAmount ? Number(form.clientAmount) : null,
      staffCanReport: form.staffCanReport,
      workplaceKeys: form.workplaceAll || invoice ? [] : form.workplaceKeys,
      staffUserIds: form.staffAll ? [] : form.staffUserIds,
    };
    if (!invoice && !form.workplaceAll && form.workplaceKeys.length === 0) {
      setError("使う勤務先を選んでください");
      return;
    }
    if (!form.staffAll && form.staffUserIds.length === 0) {
      setError("対象のスタッフを選んでください");
      return;
    }
    startTransition(async () => {
      const r = editing === "new" ? await createAllowanceAction(input) : await updateAllowanceAction(editing!, input);
      if (r.status === "error") {
        setError(r.reason);
        return;
      }
      setEditing(null);
      router.refresh();
    });
  }

  function archive(a: AllowanceRow, value: boolean) {
    startTransition(async () => {
      await setAllowanceArchivedAction(a.id, value);
      router.refresh();
    });
  }

  return (
    <section className="flex flex-col gap-3" data-testid="allowances-settings">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 font-serif-jp text-base font-bold text-primary sm:text-lg">
          手当・給料から引くもの
          <InfoPopupButton title="手当・給料から引くもの">
            帯同手当・チップなど勤務に上乗せするもの（給料明細・スタッフの請求書に入ります）と、従業員食堂の利用など給料から引くもの（給料明細の控除に「回数×金額」で入ります）。どちらも勤務ごとに付けます。
            <br />
            「スタッフの請求書で選ぶ」にしたもの（SNS投稿・家賃控除など）は勤務には付けず、業務委託のスタッフが請求書の「その他の項目」で選んで数量を入れます。
          </InfoPopupButton>
        </h2>
        <button
          type="button"
          onClick={() => open(null)}
          className="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground"
        >
          ＋追加
        </button>
      </div>
      {active.length === 0 ? <p className="py-6 text-center text-sm text-muted">まだありません。</p> : null}
      <ul className="flex flex-col gap-2">
        {active.map((a) => (
          <li key={a.id} className="flex items-center justify-between gap-2 rounded-lg border border-border bg-white p-3 text-sm" data-testid="allowance-row">
            <span className="min-w-0">
              <span className="block font-semibold">
                {a.name}
                {a.usage === "INVOICE" ? (
                  <span className="ml-1 rounded bg-sky-50 px-1 text-[10px] font-normal text-sky-700">スタッフの請求書で選ぶ</span>
                ) : a.isDeduction ? (
                  <span className="ml-1 rounded bg-rose-50 px-1 text-[10px] font-normal text-rose-700">給料から引く</span>
                ) : null}
              </span>
              <span className="block text-xs text-muted">{allowanceSummary(a)}</span>
              {allowanceScopeSummary(a, targets) ? (
                <span className="block text-xs text-primary" data-testid="allowance-scope">
                  {allowanceScopeSummary(a, targets)}
                </span>
              ) : null}
            </span>
            <span className="flex shrink-0 items-center gap-3 text-xs">
              <button type="button" onClick={() => open(a)} className="font-semibold text-primary underline">
                変更
              </button>
              <button type="button" disabled={pending} onClick={() => archive(a, true)} className="text-muted hover:text-red-600">
                しまう
              </button>
            </span>
          </li>
        ))}
      </ul>
      {archived.length > 0 ? (
        <div className="text-xs">
          <button type="button" onClick={() => setShowArchived((v) => !v)} className="text-muted underline">
            {showArchived ? "▲ しまった手当を閉じる" : `▼ しまった手当（${archived.length}件）`}
          </button>
          {showArchived ? (
            <ul className="mt-1.5 flex flex-col gap-1">
              {archived.map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-2 rounded-md bg-background px-3 py-1.5">
                  <span>{a.name}</span>
                  <button type="button" disabled={pending} onClick={() => archive(a, false)} className="text-primary underline">
                    戻す
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {editing ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4" onClick={() => setEditing(null)}>
          <div
            role="dialog"
            aria-label="手当"
            className="max-h-popup w-full max-w-sm overflow-y-auto rounded-2xl bg-white p-4 pb-0 shadow-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <h4 className="font-serif-jp text-base font-bold text-primary">
                {editing === "new" ? "項目を追加" : form.usage === "INVOICE" ? "請求書の項目を変更" : form.isDeduction ? "給料から引くものを変更" : "手当を変更"}
              </h4>
              <button type="button" onClick={() => setEditing(null)} aria-label="閉じる" className="text-muted hover:text-primary">
                ✕
              </button>
            </div>
            <div className="flex flex-col gap-4 text-sm">
              {/* 1. どこで使うか（説明つきの大きめの選択肢） */}
              <div className="flex flex-col gap-1.5">
                <span className={fieldLabel}>どこで使いますか</span>
                <div role="radiogroup" aria-label="使う所" className="flex flex-col gap-1.5">
                  {[
                    { value: "SHIFT" as const, label: "勤務に付ける", sub: "帯同手当・チップ・食堂利用など。勤務ごとに付けて給料明細・請求書に入ります" },
                    { value: "INVOICE" as const, label: "スタッフの請求書で選ぶ", sub: "SNS投稿・家賃控除など。業務委託のスタッフが請求書で選んで数量を入れます" },
                  ].map((o) => {
                    const on = form.usage === o.value;
                    return (
                      <button
                        key={o.value}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        aria-label={o.label}
                        onClick={() => setForm({ ...form, usage: o.value })}
                        className={`flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left ${
                          on ? "border-primary bg-primary/5 ring-1 ring-primary" : "border-border bg-white"
                        }`}
                      >
                        <span
                          aria-hidden
                          className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2 ${on ? "border-primary" : "border-border"}`}
                        >
                          {on ? <span className="h-2 w-2 rounded-full bg-primary" /> : null}
                        </span>
                        <span>
                          <span className={`block font-semibold ${on ? "text-primary" : ""}`}>{o.label}</span>
                          <span className="block text-xs text-muted">{o.sub}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 2. 中身（足すか引くか・名前・金額） */}
              <div className="flex flex-col gap-3 rounded-xl bg-background p-3">
                <div className="flex flex-col gap-1.5">
                  <span className={fieldLabel}>{form.usage === "INVOICE" ? "請求に足す／引く" : "給料に足す／引く"}</span>
                  <Segmented
                    label="種類"
                    value={form.isDeduction}
                    options={[
                      { value: false, label: form.usage === "INVOICE" ? "請求に足す" : "手当（給料に足す）" },
                      { value: true, label: form.usage === "INVOICE" ? "請求から引く" : "給料から引く" },
                    ]}
                    onChange={(v) => setForm({ ...form, isDeduction: v, billToClient: v === form.isDeduction ? form.billToClient : false })}
                  />
                  {form.isDeduction && form.usage === "SHIFT" ? <span className="text-xs text-muted">付けた回数だけ、給料明細の控除に入ります。</span> : null}
                </div>
                <label className="flex flex-col gap-1.5">
                  <span className={fieldLabel}>名前</span>
                  <input
                    type="text"
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder={
                      form.usage === "INVOICE" ? (form.isDeduction ? "例：家賃控除" : "例：SNS投稿") : form.isDeduction ? "例：食堂利用" : "例：帯同手当、チップ"
                    }
                    className="rounded-lg border border-border bg-white px-3 py-2 text-sm"
                    aria-label="手当の名前"
                  />
                </label>
                <div className="flex flex-col gap-1.5">
                  <span className={fieldLabel}>金額</span>
                  <Segmented
                    label="金額の決め方"
                    value={form.amountType}
                    options={[
                      { value: "FIXED" as const, label: "決まった金額" },
                      { value: "VARIABLE" as const, label: form.usage === "INVOICE" ? "スタッフが入れる" : "毎回入れる" },
                    ]}
                    onChange={(v) => setForm({ ...form, amountType: v })}
                  />
                  {form.amountType === "FIXED" ? (
                    <span className="flex items-center gap-1.5">
                      <span className="shrink-0 text-xs text-muted">{form.usage === "INVOICE" ? "1つ" : "1回"}</span>
                      <input
                        type="number"
                        min="1"
                        value={form.staffAmount}
                        onChange={(e) => setForm({ ...form, staffAmount: e.target.value })}
                        placeholder="0"
                        className="w-full rounded-lg border border-border bg-white px-3 py-2 text-right text-sm"
                        aria-label="1回の金額"
                      />
                      <span className="shrink-0 text-xs text-muted">円</span>
                    </span>
                  ) : (
                    <span className="text-xs text-muted">
                      {form.usage === "INVOICE" ? "スタッフが請求書で金額を入れます。" : "付ける時に、その日の金額を入れます（チップなど）。"}
                    </span>
                  )}
                </div>
              </div>
              {form.usage === "SHIFT" ? (
              <>
              <div className="flex flex-col gap-1 text-xs">
                <label className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    checked={form.billToClient}
                    onChange={(e) => setForm({ ...form, billToClient: e.target.checked })}
                    className="mt-0.5"
                    aria-label={form.isDeduction ? "依頼主の請求書からも引く" : "依頼主にも請求する"}
                  />
                  <span>
                    {form.isDeduction ? "依頼主の請求書からも引く" : "依頼主にも請求する"}
                    <span className="block text-muted">
                      {form.isDeduction ? "請求書にマイナスの行で入ります。" : "請求書に勤務ごとの行で入ります。"}
                    </span>
                  </span>
                </label>
                {form.billToClient && form.amountType === "FIXED" ? (
                  <label className="ml-6 flex flex-wrap items-center gap-1.5">
                    <span className="text-muted">{form.isDeduction ? "引く金額" : "請求する金額"}</span>
                    <input
                      type="number"
                      min="1"
                      value={form.clientAmount}
                      onChange={(e) => setForm({ ...form, clientAmount: e.target.value })}
                      placeholder={form.staffAmount || "同じ"}
                      className="w-24 rounded-lg border border-border px-2 py-1 text-sm"
                      aria-label={form.isDeduction ? "依頼主の請求書から引く金額" : "依頼主に請求する金額"}
                    />
                    <span className="text-muted">円（空欄なら上と同じ）</span>
                  </label>
                ) : null}
              </div>
              <label className="flex items-start gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={form.staffCanReport}
                  onChange={(e) => setForm({ ...form, staffCanReport: e.target.checked })}
                  className="mt-0.5"
                />
                <span>
                  スタッフも業務報告で選べる
                  <span className="block text-muted">外すと、会社だけが付けられます。</span>
                </span>
              </label>
              {targets.workplaces.length > 0 ? (
                <ScopePicker
                  label="使う勤務先"
                  allLabel="すべて"
                  someLabel="選んだ勤務先だけ"
                  testId="allowance-workplaces"
                  all={form.workplaceAll}
                  selected={form.workplaceKeys}
                  options={[{ id: INHOUSE, name: "自社" }, ...targets.workplaces.map((w) => ({ id: w.key, name: w.name }))]}
                  onChange={(all, selected) => setForm({ ...form, workplaceAll: all, workplaceKeys: selected })}
                />
              ) : null}
              </>
              ) : null}
              {targets.staff.length > 0 ? (
                <ScopePicker
                  label="対象のスタッフ"
                  allLabel="すべて"
                  someLabel="選んだ人だけ"
                  testId="allowance-staff"
                  all={form.staffAll}
                  selected={form.staffUserIds}
                  options={targets.staff.map((st) => ({ id: st.userId, name: st.name }))}
                  onChange={(all, selected) => setForm({ ...form, staffAll: all, staffUserIds: selected })}
                />
              ) : null}
              {editing !== "new" ? <p className="text-xs text-muted">変えた内容は、これから付ける分から使われます（もう付けた勤務の金額は変わりません）。</p> : null}
              {error ? <p className="text-xs text-red-600">{error}</p> : null}
              {/* 中身が長くてスクロールしても、保存はいつも下に見えるようにする */}
              <div className="sticky bottom-0 -mx-4 border-t border-border/60 bg-white px-4 py-3">
                <button
                  type="button"
                  disabled={pending}
                  onClick={save}
                  className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
                >
                  保存
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

// 「すべて／選んだものだけ」と、選ぶ一覧（勤務先・スタッフ）。選んだ勤務・人の業務報告にだけ、この手当が出る。
// 見出しは上の行に置き、切り替えは横いっぱいにする（狭い画面で文字が2段にならないように）。数が多い時は名前で探せる
function ScopePicker({
  label,
  allLabel,
  someLabel,
  testId,
  all,
  selected,
  options,
  onChange,
}: {
  label: string;
  allLabel: string;
  someLabel: string;
  testId: string;
  all: boolean;
  selected: string[];
  options: { id: string; name: string }[];
  onChange: (all: boolean, selected: string[]) => void;
}) {
  const [query, setQuery] = useState("");
  // 「山田 太郎」を「山田太郎」でも見つけられるよう、空白を除いて比べる
  const norm = (v: string) => v.replace(/[\s　]/g, "").toLowerCase();
  const q = norm(query);
  const shown = q ? options.filter((o) => norm(o.name).includes(q)) : options;
  return (
    <div className="flex flex-col gap-1.5" data-testid={testId}>
      <span className="flex items-baseline justify-between gap-2">
        <span className={fieldLabel}>{label}</span>
        {!all && selected.length > 0 ? <span className="text-xs text-primary">{selected.length}{label.includes("スタッフ") ? "人" : "件"}を選択中</span> : null}
      </span>
      <Segmented
        label={label}
        value={all}
        options={[
          { value: true, label: allLabel },
          { value: false, label: someLabel },
        ]}
        onChange={(v) => onChange(v, selected)}
      />
      {!all ? (
        <div className="flex flex-col gap-1.5 rounded-lg border border-border p-2">
          {options.length > 6 ? (
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="名前で探す"
              aria-label={`${label}を探す`}
              className="rounded-md border border-border bg-white px-2.5 py-1.5 text-sm"
            />
          ) : null}
          <div className="flex max-h-44 flex-col gap-1 overflow-y-auto text-sm">
            {shown.map((o) => (
              <label key={o.id} className="flex items-center gap-2 py-0.5">
                <input
                  type="checkbox"
                  checked={selected.includes(o.id)}
                  onChange={(e) => onChange(false, e.target.checked ? [...selected, o.id] : selected.filter((id) => id !== o.id))}
                  className="h-4 w-4 accent-primary"
                />
                <span>{o.name}</span>
              </label>
            ))}
            {shown.length === 0 ? <span className="py-1 text-xs text-muted">見つかりません</span> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
