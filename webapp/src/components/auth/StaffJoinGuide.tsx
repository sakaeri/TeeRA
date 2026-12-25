// スタッフとして働く人への案内。会社を作らずに、招待URLから参加してもらう
export function StaffJoinGuide({ hasAccount }: { hasAccount: boolean }) {
  return (
    <div data-testid="staff-guide">
      <ol className="mb-4 flex list-decimal flex-col gap-2 pl-5 text-sm">
        <li>
          所属先の会社から届いた<span className="font-semibold">招待URL</span>（メールやLINE）を開く
        </li>
        {hasAccount ? (
          <li>
            <span className="font-semibold">「参加する」</span>を押す（ログインを求められたら、このメールアドレスでログインする）
          </li>
        ) : (
          <li>
            <span className="font-semibold">「アカウントを作成して参加する」</span>を押して、氏名とメールアドレスを入れる
          </li>
        )}
      </ol>
      <p className="rounded-lg bg-background px-3 py-2 text-xs text-muted">
        招待URLが届いていない時は、所属先の会社に「TeeRAの招待URLを送ってください」と伝えてください。
      </p>
    </div>
  );
}
