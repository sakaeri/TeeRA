"use client";

import { useState, useTransition } from "react";
import { updateMyNameAction } from "@/app/actions/account";
import { EMPTY_NAME, NameFields, isNameComplete } from "@/components/NameFields";

// 自分の氏名を直す。掛け持ちの人の氏名は会社側では変えられないので、本人がここで直す
export function NameForm({ currentName }: { currentName: string }) {
  const [name, setName] = useState(EMPTY_NAME);
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <div className="flex flex-col gap-2" data-testid="account-name">
      <div className="flex items-center justify-between gap-3 text-sm">
        <span>
          <span className="text-foreground/80">氏名：</span>
          {currentName}
        </span>
        {open ? null : (
          <button
            type="button"
            onClick={() => {
              setMessage(null);
              setOpen(true);
            }}
            className="shrink-0 text-primary underline"
          >
            氏名を変更する
          </button>
        )}
      </div>
      {open ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setMessage(null);
            startTransition(async () => {
              try {
                await updateMyNameAction(name);
                setName(EMPTY_NAME);
                setOpen(false);
                setMessage({ ok: true, text: "氏名を変更しました。" });
              } catch {
                setMessage({ ok: false, text: "変更できませんでした。もう一度お試しください。" });
              }
            });
          }}
          className="flex flex-col gap-3"
        >
          <NameFields value={name} onChange={setName} autoFill />
          <p className="text-xs text-muted">書類にも使うので、正式な氏名を入れてください。所属しているすべての会社の名簿に反映されます。</p>
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={pending || !isNameComplete(name)}
              className="rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-60"
            >
              {pending ? "変更中…" : "変更する"}
            </button>
            <button type="button" onClick={() => setOpen(false)} className="rounded-lg px-4 py-2.5 text-sm text-muted">
              キャンセル
            </button>
          </div>
        </form>
      ) : null}
      {message ? <p className={`text-sm ${message.ok ? "text-green-700" : "text-red-600"}`}>{message.text}</p> : null}
    </div>
  );
}
