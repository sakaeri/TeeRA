"use client";

import { useState, useTransition } from "react";
import { setCancellationNoteAction } from "@/app/company/cancellations/actions";

// キャンセルのメモ。書いて欄から外れたら保存する（請求書・給料明細を作る画面の「この月のキャンセル」に出る）
export function CancellationNote({ shiftId, initial, compact = false }: { shiftId: string; initial: string; compact?: boolean }) {
  const [value, setValue] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [pending, startTransition] = useTransition();
  return (
    <label className={`flex flex-col gap-0.5 text-xs ${compact ? "" : "rounded-xl bg-background px-3 py-2"}`} data-testid="cancellation-note">
      <span className="text-muted">キャンセルのメモ{pending ? "（保存中…）" : ""}</span>
      <textarea
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => {
          if (value.trim() === saved.trim()) return;
          setSaved(value);
          startTransition(() => setCancellationNoteAction(shiftId, value));
        }}
        rows={compact ? 1 : 2}
        maxLength={500}
        placeholder="例：前日17時に電話で取消。本人には連絡済み"
        className="rounded-lg border border-border bg-white px-2 py-1 text-sm text-foreground"
      />
    </label>
  );
}
