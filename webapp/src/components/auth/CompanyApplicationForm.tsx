"use client";

import { useActionState, useState } from "react";
import { applyForCompanyAction, type FormState } from "@/app/actions/auth";
import { CompanyApplicationFields } from "@/components/auth/CompanyApplicationFields";

// もうアカウントがあって、どこの会社にも入っていない人が、会社として申し込む。
// 登録用のURLをメールで送り、それを開くと会社を作れる
export function CompanyApplicationForm() {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState<FormState, FormData>(applyForCompanyAction, undefined);

  if (state?.message === "sent") {
    return (
      <p className="rounded-2xl border border-border bg-white/60 p-5 text-sm text-foreground/80" data-testid="company-application-sent">
        会社の登録用URLをメールで送りました。メールのリンクを開いて、登録を完了してください（リンクは24時間有効です）。
      </p>
    );
  }
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="w-full text-center text-xs text-muted underline">
        スタッフを管理する会社の代表者・担当者の方はこちら
      </button>
    );
  }
  return (
    <form action={action} className="flex flex-col gap-4 rounded-2xl border border-border bg-white/60 p-6">
      <h2 className="text-base font-semibold">会社の申し込み</h2>
      <CompanyApplicationFields errors={state?.errors} />
      <button
        type="submit"
        disabled={pending}
        className="rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-60"
      >
        {pending ? "送信中…" : "登録用URLをメールで受け取る"}
      </button>
    </form>
  );
}
