"use client";

import { useEffect, useRef } from "react";
import { useFormStatus } from "react-dom";
import { confirmMagicLinkAction } from "@/app/actions/auth";

// メールのリンクを開いた画面。開いたらそのままログインを進める（ボタンは、自動で進まなかった時のため）。
// 開いただけではリンクを使い切らないので、メールの安全確認が先に開いても、本人が使える。
export function MagicLinkLogin({ token }: { token: string }) {
  const form = useRef<HTMLFormElement>(null);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    form.current?.requestSubmit();
  }, []);

  return (
    <form ref={form} action={confirmMagicLinkAction.bind(null, token)}>
      <SubmitButton />
    </form>
  );
}

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className="w-full rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-60"
    >
      {pending ? "ログイン中…" : "ログインする"}
    </button>
  );
}
