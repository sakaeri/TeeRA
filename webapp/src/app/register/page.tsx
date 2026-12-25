import Link from "next/link";
import type { ReactNode } from "react";
import { RegisterForm } from "@/components/auth/RegisterForm";
import { StaffJoinGuide } from "@/components/auth/StaffJoinGuide";
import { findSharedSignupCode } from "@/lib/domain/signupCodes";

// ・招待URLから（?invite=）… スタッフや取引先としての登録
// ・営業代行などに渡したURLから（?code=）… 会社としての登録
// ・どちらも無い … 先に「会社」か「スタッフ」かを選ぶ。会社は会社名・電話番号も入れて申し込み（?as=company）、
//   スタッフには招待URLから登録する案内だけを出す（?as=staff）
export default async function RegisterPage({ searchParams }: PageProps<"/register">) {
  const params = await searchParams;
  const text = (value: string | string[] | undefined) => (typeof value === "string" && value ? value : undefined);
  const inviteToken = text(params.invite);
  const requestedCode = text(params.code);
  const signupCode = inviteToken ? undefined : (await findSharedSignupCode(requestedCode))?.code;
  const as = text(params.as);

  const staffNote = (
    <p className="-mt-3 mb-5 rounded-lg bg-accent/10 px-3 py-2 text-xs text-foreground/80" data-testid="register-staff-note">
      ここは会社の登録画面です。スタッフとして働く方は、所属先の会社から届いた招待URLから登録してください。
    </p>
  );
  const backLink = (
    <Link href="/register" className="mt-4 block text-center text-sm text-muted underline">
      ← 選び直す
    </Link>
  );

  if (inviteToken) {
    return (
      <Shell title="アカウントを作成">
        <RegisterForm inviteToken={inviteToken} />
      </Shell>
    );
  }
  if (signupCode) {
    return (
      <Shell title="会社のアカウントを作成">
        {staffNote}
        <RegisterForm signupCode={signupCode} />
      </Shell>
    );
  }
  if (as === "company") {
    return (
      <Shell title="会社として申し込む">
        {staffNote}
        <RegisterForm companyApplication />
        {backLink}
      </Shell>
    );
  }
  if (as === "staff") {
    return (
      <Shell title="スタッフとして働く方">
        <StaffJoinGuide hasAccount={false} />
        {backLink}
      </Shell>
    );
  }
  return (
    <Shell title="どちらで使いますか？">
      {requestedCode ? (
        <p className="-mt-3 mb-5 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" data-testid="signup-code-invalid">
          この登録用URLは、今は使えません。会社の方は、下の「会社として使う」から申し込めます。
        </p>
      ) : null}
      <div className="flex flex-col gap-3" data-testid="register-chooser">
        <ChoiceLink href="/register?as=staff" title="スタッフとして働く" note="会社から招待URLが届きます" />
        <ChoiceLink href="/register?as=company" title="会社として使う" note="シフト・給料明細・請求書を作る側の方" />
      </div>
      <p className="mt-6 text-center text-sm text-muted">
        すでにアカウントをお持ちの方は{" "}
        <Link href="/login" className="text-primary underline">
          ログイン
        </Link>
      </p>
    </Shell>
  );
}

function ChoiceLink({ href, title, note }: { href: string; title: string; note: string }) {
  return (
    <Link href={href} className="block rounded-lg border border-border bg-white px-4 py-3.5 hover:border-primary">
      <span className="block text-base font-semibold text-primary">{title}</span>
      <span className="block text-xs text-muted">{note}</span>
    </Link>
  );
}

function Shell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center px-6 py-16">
      <div className="mb-8 text-center font-serif-jp text-2xl font-bold text-primary">TeeRA</div>
      <div className="rounded-2xl border border-border bg-white/60 p-6">
        <h1 className="mb-6 text-center text-lg font-semibold">{title}</h1>
        {children}
      </div>
    </main>
  );
}
