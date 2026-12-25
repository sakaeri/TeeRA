import Link from "next/link";
import type { ReactNode } from "react";
import { RegisterForm } from "@/components/auth/RegisterForm";
import { StaffJoinGuide } from "@/components/auth/StaffJoinGuide";
import { findSharedSignupCode } from "@/lib/domain/signupCodes";

// ・招待URLから（?invite=）… スタッフや取引先としての登録
// ・営業代行などに渡したURLから（?code=）… 会社としての登録
// ・トップページの「会社の申し込み」から（?as=company）… 会社名・電話番号も入れて申し込む
// ・どれでもない … 登録欄は出さず、招待URLから登録する案内を出す。「会社かスタッフか」を選ばせると
//   間違える人が多かったので、選ぶ画面は置かない
export default async function RegisterPage({ searchParams }: PageProps<"/register">) {
  const params = await searchParams;
  const text = (value: string | string[] | undefined) => (typeof value === "string" && value ? value : undefined);
  const inviteToken = text(params.invite);
  const requestedCode = text(params.code);
  const signupCode = inviteToken ? undefined : (await findSharedSignupCode(requestedCode))?.code;
  const as = text(params.as);

  const staffNote = (
    <p className="-mt-3 mb-5 rounded-lg bg-accent/10 px-3 py-2 text-xs text-foreground/80" data-testid="register-staff-note">
      ここは、スタッフを管理する会社が使い始めるための画面です。スタッフとして働く方は、ここからは登録しません。所属先の会社から届いた招待URLを開いてください。
    </p>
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
      <Shell title="会社の申し込み">
        {staffNote}
        <RegisterForm companyApplication />
      </Shell>
    );
  }
  return (
    <Shell title={requestedCode ? "この登録用URLは、今は使えません" : "招待URLから登録してください"}>
      <p className="-mt-3 mb-4 text-sm text-foreground/80">
        {requestedCode
          ? "URLを渡された方に、新しいURLをもらってください。スタッフとして働く方は、次の順で登録してください。"
          : "スタッフとして働く方は、次の順で登録してください。"}
      </p>
      <StaffJoinGuide hasAccount={false} />
      <Link href="/login" className="mt-5 block rounded-lg border border-primary bg-white px-4 py-2.5 text-center text-sm font-semibold text-primary">
        もう登録した方はログイン
      </Link>
      <p className="mt-6 text-center text-xs text-muted">
        スタッフを管理する会社の代表者・担当者の方は{" "}
        <Link href="/register?as=company" className="underline">
          会社の申し込み
        </Link>
      </p>
    </Shell>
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
