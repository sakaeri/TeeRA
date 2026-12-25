"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import { registerAction, type FormState } from "@/app/actions/auth";
import { CompanyApplicationFields } from "@/components/auth/CompanyApplicationFields";
import { EMPTY_NAME, NameFields } from "@/components/NameFields";

export function RegisterForm({
  inviteToken,
  signupCode,
  companyApplication = false,
}: {
  inviteToken?: string;
  signupCode?: string;
  // 招待も登録用URLも無い人の、会社としての申し込み（会社名・電話番号も入れてもらう）
  companyApplication?: boolean;
}) {
  const [state, action, pending] = useActionState<FormState, FormData>(
    registerAction,
    undefined,
  );
  const [name, setName] = useState(EMPTY_NAME);
  const [email, setEmail] = useState("");
  // もうアカウントがある人は、ログインした後にこの登録の続きへ戻す
  const loginHref = inviteToken
    ? `/login?from=/invite/${inviteToken}`
    : signupCode
      ? `/login?from=${encodeURIComponent(`/register/company?code=${signupCode}`)}`
      : "/login";

  if (state?.message === "sent") {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm text-foreground/80">
          ご入力いただいたメールアドレス宛に、登録を完了するための確認メールを送信しました。メール内のリンクをクリックして登録を完了してください（リンクは24時間有効です）。
        </p>
        <p className="text-xs text-muted">
          メールが届かない場合は、迷惑メールフォルダもご確認ください。
        </p>
        <Link href="/login" className="text-center text-sm text-primary underline">
          ログイン画面に戻る
        </Link>
      </div>
    );
  }

  return (
    <form action={action} className="flex flex-col gap-4">
      {inviteToken ? (
        <input type="hidden" name="inviteToken" value={inviteToken} />
      ) : null}
      {signupCode ? <input type="hidden" name="signupCode" value={signupCode} /> : null}
      {companyApplication ? <CompanyApplicationFields errors={state?.errors} /> : null}

      <div className="flex flex-col gap-1">
        {companyApplication ? <p className="text-sm font-semibold">管理者になる方の氏名</p> : null}
        <NameFields value={name} onChange={setName} autoFill />
        <p className="text-xs text-muted">書類にも使うので、正式な氏名を入れてください。</p>
        {state?.errors?.name ? (
          <p className="text-xs text-red-600">{state.errors.name[0]}</p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor="email" className="text-sm text-foreground/80">
          メールアドレス
        </label>
        <input
          id="email"
          name="email"
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="rounded-lg border border-border bg-white px-3.5 py-2.5 text-sm outline-none focus:border-primary"
        />
        <p className="text-xs text-muted">このメールアドレス宛に確認メールを送信します。</p>
        {state?.errors?.email ? (
          <p className="text-xs text-red-600">{state.errors.email[0]}</p>
        ) : null}
        {state?.errors?.alreadyRegistered ? (
          // もうアカウントがある人は、登録し直さずにログインすれば（招待もそのまま）参加できる
          <div className="mt-1 rounded-lg bg-accent/10 px-3 py-2.5 text-xs" data-testid="already-registered">
            <p className="mb-2 text-foreground/80">
              {inviteToken
                ? "このメールアドレスのアカウントはもうあります。ログインすると、そのまま招待に参加できます。"
                : "このメールアドレスのアカウントはもうあります。ログインしてください。"}
            </p>
            <Link
              href={loginHref}
              className="block rounded-lg bg-primary px-3 py-2 text-center text-sm font-semibold text-primary-foreground"
            >
              {inviteToken ? "ログインして参加する" : "ログインする"}
            </Link>
          </div>
        ) : null}
      </div>

      {state?.message ? (
        <p className="text-sm text-red-600">{state.message}</p>
      ) : null}

      <p className="mt-1 text-xs text-muted" data-testid="register-terms">
        「確認メールを送信する」を押すと、
        <Link href="/terms" target="_blank" className="text-primary underline">
          利用規約
        </Link>
        と
        <Link href="/privacy" target="_blank" className="text-primary underline">
          プライバシーポリシー
        </Link>
        に同意したものとします。
      </p>

      <button
        type="submit"
        disabled={pending}
        className="mt-2 rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-60"
      >
        {pending ? "送信中…" : "確認メールを送信する"}
      </button>

      <p className="mt-2 text-center text-sm text-muted">
        すでにアカウントをお持ちの方は{" "}
        <Link
          href={loginHref}
          className="text-primary underline"
        >
          ログイン
        </Link>
      </p>
    </form>
  );
}
