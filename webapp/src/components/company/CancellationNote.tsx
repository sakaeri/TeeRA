"use client";

import { useState, useTransition } from "react";
import { setCancellationNoteAction } from "@/app/company/cancellations/actions";

// キャンセルのメモ。書いて欄から外れたら保存する（請求書・給料明細を作る画面の「この月のキャンセル」に出る）
// inline：カレンダーの変更履歴の中に置く小さい形。ふだんはメモの文字（無ければ「＋メモ」）だけ出し、押すと書ける
export function CancellationNote({
  shiftId,
  initial,
  compact = false,
  inline = false,
}: {
  shiftId: string;
  initial: string;
  compact?: boolean;
  inline?: boolean;
}) {
  const [value, setValue] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [editing, setEditing] = useState(false);
  const [pending, startTransition] = useTransition();

  function save() {
    if (value.trim() === saved.trim()) return;
    setSaved(value);
    startTransition(() => setCancellationNoteAction(shiftId, value));
  }

  if (inline && !editing) {
    return (
      <button
        type="button"
        onClick={() => setEditing(true)}
        className="text-left text-[11px] text-muted/80 underline decoration-dotted underline-offset-2 hover:text-muted"
        data-testid="cancellation-note"
      >
        {pending ? "保存中…" : saved.trim() ? `メモ：${saved}` : "＋メモ"}
      </button>
    );
  }

  return (
    <label
      className={`flex flex-col gap-0.5 text-xs ${compact || inline ? "" : "rounded-xl bg-background px-3 py-2"}`}
      data-testid="cancellation-note"
    >
      <span className={inline ? "text-[11px] text-muted/80" : "text-muted"}>キャンセルのメモ{pending ? "（保存中…）" : ""}</span>
      <textarea
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => {
          save();
          if (inline) setEditing(false);
        }}
        autoFocus={inline}
        rows={compact || inline ? 1 : 2}
        maxLength={500}
        placeholder={inline ? "例：前日に電話で取消" : "例：前日17時に電話で取消。本人には連絡済み"}
        className={`rounded-lg border border-border bg-white px-2 py-1 text-foreground ${inline ? "w-full resize-none text-xs" : "text-sm"}`}
      />
    </label>
  );
}
