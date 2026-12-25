import { redirect } from "next/navigation";
import { verifySession, getActiveMembership } from "@/lib/auth/session";
import { CompanyApplicationForm } from "@/components/auth/CompanyApplicationForm";
import { CreateCompanyForm } from "@/components/auth/CreateCompanyForm";
import { StaffJoinGuide } from "@/components/auth/StaffJoinGuide";
import { logoutAction } from "@/app/actions/auth";
import { findUnansweredInvite } from "@/lib/domain/invites";
import { findCompanySignupGrant } from "@/lib/domain/signupCodes";

// どこの会社にも入っていない人の画面。会社を作る欄は、申込コードがある人（と、取引先から招待された人）
// だけに出す。それ以外の人には、スタッフとして招待URLから参加する案内を出す。
export default async function CreateCompanyPage({
  searchParams,
}: PageProps<"/register/company">) {
  const { userId } = await verifySession();
  const membership = await getActiveMembership(userId);
  const sp = await searchParams;
  const inviteToken = typeof sp.invite === "string" && sp.invite ? sp.invite : undefined;
  const code = typeof sp.code === "string" && sp.code ? sp.code : undefined;
  if (membership) {
    redirect(inviteToken ? `/invite/${inviteToken}` : "/home");
  }
  const grant = await findCompanySignupGrant(userId, { code, inviteToken });
  if (!grant) {
    const unanswered = await findUnansweredInvite(userId);
    if (unanswered) redirect(`/invite/${unanswered}`);
  }

  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center px-6 py-16">
      <div className="mb-8 text-center font-serif-jp text-2xl font-bold text-primary">
        TeeRA
      </div>
      {grant ? (
        <div className="rounded-2xl border border-border bg-white/60 p-6">
          <h1 className="mb-2 text-lg font-semibold">
            {inviteToken ? "まだ事業所がありません" : "シフト管理する事業所の登録をお願いします"}
          </h1>
          <p className="mb-6 text-sm text-muted">
            {inviteToken ? "取引先からの招待を受け取るには、まず事業所を作成してください。" : "事業所名を確認して、「事業所を作成」を押してください。"}
          </p>
          <CreateCompanyForm inviteToken={inviteToken} signupCode={code} defaultName={grant.companyName ?? undefined} />
        </div>
      ) : (
        <>
          <div className="mb-6 rounded-2xl border border-accent/40 bg-white p-6">
            <h1 className="mb-3 text-lg font-semibold text-primary">まだどの会社にも参加していません</h1>
            <p className="mb-3 text-sm text-foreground/80">スタッフとして働く方は、次の順で参加してください。</p>
            <StaffJoinGuide hasAccount />
          </div>
          <CompanyApplicationForm />
        </>
      )}
      <form action={logoutAction} className="mt-4">
        <button type="submit" className="w-full text-center text-sm text-muted hover:text-foreground">
          別のアカウントでログインし直す（ログアウト）
        </button>
      </form>
    </main>
  );
}
