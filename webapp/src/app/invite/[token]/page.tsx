import Link from "next/link";
import { auth } from "@/auth";
import { lookupInvite } from "@/lib/domain/invites";
import { redeemInviteAction, redeemCompanyRelationshipInviteAction } from "@/app/actions/auth";
import { listMyMemberships, getActiveMembership } from "@/lib/auth/session";

const KIND_LABEL: Record<string, string> = {
  STAFF: "スタッフ",
  COMPANY_ADMIN_TRANSFER: "本部管理者/編集者",
  CLIENT_UPGRADE: "依頼主",
  AGENCY_UPGRADE: "派遣会社",
};

export default async function InvitePage({
  params,
  searchParams,
}: PageProps<"/invite/[token]">) {
  const { token } = await params;
  const sp = await searchParams;
  const errorKey = typeof sp.error === "string" ? sp.error : undefined;

  const session = await auth();
  const result = await lookupInvite(token);

  if (result.status === "not_found") {
    return <InviteMessage title="招待リンクが見つかりません" next="URLが途中で切れているかもしれません。開けない時は、会社の担当者に聞いてみてください。" />;
  }
  if (result.status === "used") {
    return <InviteMessage title="この招待リンクはすでに使用されています" next="参加がお済みの方は、ログインしてください。まだの方は、会社の担当者に新しい招待URLをもらってください。" />;
  }
  if (result.status === "expired") {
    return <InviteMessage title="この招待リンクは有効期限が切れています" next="お手数ですが、会社の担当者に新しい招待URLをもらってください。" />;
  }

  const { invite } = result;
  const teamName = invite.team?.name;
  // 架空派遣会社（プロキシ）にタグ付けされたスタッフ招待だけ、通常の自社
  // スタッフ招待と区別できるよう対象の派遣会社名を明示する
  // （inviteAgencyTaggedStaffAction経由の招待にだけcompanyRelationshipが
  // 付く。実体のある取引先連携の招待＝CLIENT_UPGRADE/AGENCY_UPGRADEは
  // isCompanyRelationshipInviteで別扱いなので、ここはkind==="STAFF"限定で
  // 安全に判定できる）。
  const agencyTagName = invite.kind === "STAFF" ? invite.companyRelationship?.proxyName : null;
  // CLIENT_UPGRADE/AGENCY_UPGRADE（既存の仮依頼主/仮派遣会社を本アカウント
  // と連携する招待）も同様に、対象の仮会社名を明示しないと「依頼主」
  // 「派遣会社」とだけ出て、どの仮アカウントの話なのか全く分からない
  // （「本アカウントを招待」で仮アカウント無しに新規発行した場合は
  // companyRelationshipId/proxyNameが無いので従来通りの表示になる）。
  const relationshipProxyName =
    invite.kind === "CLIENT_UPGRADE" || invite.kind === "AGENCY_UPGRADE"
      ? invite.companyRelationship?.proxyName
      : null;
  // チーム招待（マネージャー/リーダー）は「スタッフ（チーム名）として参加
  // します」だと不自然な上、権限（マネージャー/リーダー）がどこにも表示
  // されない。「チーム名の権限」の形にまとめて自然な文にする。
  const teamRoleLabel =
    invite.targetTeamRole === "TEAM_MANAGER"
      ? "マネージャー"
      : invite.targetTeamRole === "TEAM_LEADER"
        ? "リーダー"
        : null;
  const kindLabel = agencyTagName
    ? `${agencyTagName}の派遣スタッフ`
    : relationshipProxyName
      ? `「${relationshipProxyName}」の本アカウント`
      : teamName
        ? `${teamName}の${teamRoleLabel ?? "スタッフ"}`
        : (KIND_LABEL[invite.kind] ?? invite.kind);

  if (!session?.user?.id) {
    return (
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-6 py-16">
        <div className="mb-8 text-center font-serif-jp text-2xl font-bold text-primary">
          TeeRA
        </div>
        <div className="rounded-2xl border border-border bg-white/60 p-6 text-center">
          <h1 className="mb-2 text-lg font-semibold">
            {invite.company.name} への招待
          </h1>
          <p className="mb-6 text-sm text-muted">
            {kindLabel}
            として参加します。まずアカウントを作成してください。
          </p>
          <Link
            href={`/register?invite=${token}`}
            className="block rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground"
          >
            アカウントを作成して参加する
          </Link>
          <p className="mt-3 text-center text-sm text-muted">
            すでにアカウントをお持ちの方は{" "}
            <Link href={`/login?from=/invite/${token}`} className="text-primary underline">
              ログイン
            </Link>
          </p>
        </div>
      </main>
    );
  }

  // ダブルワーク・兼務対応: 複数社所属を許すので、「どこか1社にでも
  // 所属していたら拒否」ではなく、この招待先の会社に既に所属しているかだけ
  // を見る。CLIENT_UPGRADE/AGENCY_UPGRADE（会社同士を結びつける招待）は
  // 「今どの会社として動いているか」（アクティブ会社）で受諾する。
  const myMemberships = await listMyMemberships(session.user.id);
  const membershipAtThisCompany = myMemberships.find((m) => m.companyId === invite.companyId);
  const isCompanyRelationshipInvite = invite.kind === "CLIENT_UPGRADE" || invite.kind === "AGENCY_UPGRADE";
  const activeMembership = isCompanyRelationshipInvite ? await getActiveMembership(session.user.id) : null;

  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-6 py-16">
      <div className="mb-8 text-center font-serif-jp text-2xl font-bold text-primary">
        TeeRA
      </div>
      <div className="rounded-2xl border border-border bg-white/60 p-6 text-center">
        <h1 className="mb-2 text-lg font-semibold">
          {invite.company.name} への招待
        </h1>
        <p className="mb-6 text-sm text-muted">
          {kindLabel}
          として参加します。
        </p>

        {errorKey === "already_member_of_this_company" ? (
          <p className="mb-4 text-sm text-red-600">
            このアカウントはすでにこの会社に所属しています。
            {invite.kind === "COMPANY_ADMIN_TRANSFER"
              ? "本部メンバーにしたい場合は、招待ではなく、既存の本部管理者が「設定＞本部メンバー権限」の「＋招待」→「既存スタッフから選ぶ」から本部管理者にしてください。"
              : ""}
          </p>
        ) : null}
        {errorKey === "requires_admin" ? (
          <p className="mb-4 text-sm text-red-600">
            自社の管理者/編集者のみがこの招待を受け取れます。
          </p>
        ) : null}
        {errorKey === "relationship_already_linked" ? (
          <p className="mb-4 text-sm text-red-600">
            この招待URLは古く、すでに別の会社と連携済みです。招待元に新しい招待URLを発行してもらってください。
          </p>
        ) : null}
        {errorKey === "own_company_invite" ? (
          <p className="mb-4 text-sm text-red-600">
            これは自分の会社の招待URLです。相手の会社に送ってください。
          </p>
        ) : null}
        {errorKey === "already_linked_to_this_company" ? (
          <p className="mb-4 text-sm text-red-600">
            この会社とはすでに連携済みです。
          </p>
        ) : null}

        {isCompanyRelationshipInvite ? (
          !activeMembership ? (
            <div>
              <p className="mb-4 text-sm text-muted">
                この招待は事業所同士を結びつけるものです。先に事業所を作成してください。
              </p>
              <Link
                href={`/register/company?invite=${token}`}
                className="block rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground"
              >
                事業所を作成する
              </Link>
            </div>
          ) : activeMembership.role === "STAFF" ? (
            <div>
              <p className="mb-4 text-sm text-red-600">自社の管理者/編集者のみがこの招待を受け取れます。</p>
              <Link
                href="/"
                className="block rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground"
              >
                ログイン
              </Link>
            </div>
          ) : (
            <form
              action={async () => {
                "use server";
                await redeemCompanyRelationshipInviteAction(token);
              }}
            >
              <button
                type="submit"
                className="w-full rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground"
              >
                {activeMembership.companyName}として招待を受け取る
              </button>
            </form>
          )
        ) : membershipAtThisCompany ? (
          <div>
            <p className="mb-4 text-sm text-red-600">
              このアカウントはすでにこの会社に所属しています。
              {invite.kind === "COMPANY_ADMIN_TRANSFER"
                ? "本部メンバーにしたい場合は、招待ではなく、既存の本部管理者が「設定＞本部メンバー権限」の「＋招待」→「既存スタッフから選ぶ」から本部管理者にしてください。"
                : ""}
            </p>
            <Link
              href="/"
              className="block rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground"
            >
              ログイン
            </Link>
          </div>
        ) : (
          <form
            action={async () => {
              "use server";
              await redeemInviteAction(token);
            }}
          >
            <button
              type="submit"
              className="w-full rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground"
            >
              参加する
            </button>
          </form>
        )}
      </div>
    </main>
  );
}

// 使えない招待URL。自分でTeeRAを探して会社として登録してしまわないように、次にすることをはっきり書く
function InviteMessage({ title, next }: { title: string; next: string }) {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-6 py-16">
      <div className="mb-8 text-center font-serif-jp text-2xl font-bold text-primary">
        TeeRA
      </div>
      <div className="rounded-2xl border border-border bg-white/60 p-6 text-center">
        <h1 className="mb-4 text-lg font-semibold">{title}</h1>
        <p className="mb-5 text-sm text-foreground/80">{next}</p>
        <Link
          href="/login"
          className="block rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground"
        >
          ログイン
        </Link>
      </div>
    </main>
  );
}
