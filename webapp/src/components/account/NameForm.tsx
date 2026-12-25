"use client";

import { useState, useTransition } from "react";
import { updateMyNameAction } from "@/app/actions/account";

// 自分の氏名を直す。掛け持ちの人の氏名は会社側では変えられないので、本人がここで直す
export function NameForm({ initialName }: { initialName: string }) {
  const [name, setName] = useState(initialName);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setMessage(null);
        startTransition(async () => {
          try {
            await updateMyNameAction(name);
            setMessage({ ok: true, text: "氏名を変更しました。" });
          } catch {
            setMessage({ ok: false, text: "変更できませんでした。もう一度お試しください。" });
          }
        });
      }}
      className="flex flex-col gap-2"
    >
      <label htmlFor="accountName" className="text-sm text-foreground/80">
        氏名
      </label>
      <div className="flex gap-2">
        <input
          id="accountName"
          type="text"
          required
          maxLength={100}
          autoComplete="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="min-w-0 flex-1 rounded-lg border border-border bg-white px-3.5 py-2.5 text-sm outline-none focus:border-primary"
        />
        <button
          type="submit"
          disabled={pending || !name.trim()}
          className="shrink-0 rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-60"
        >
          {pending ? "変更中…" : "変更する"}
        </button>
      </div>
      <p className="text-xs text-muted">所属しているすべての会社の名簿に反映されます。</p>
      {message ? <p className={`text-sm ${message.ok ? "text-green-700" : "text-red-600"}`}>{message.text}</p> : null}
    </form>
  );
}
