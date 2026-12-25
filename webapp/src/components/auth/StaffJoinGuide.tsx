// スタッフとして働く人への案内。会社を作らずに、招待URLから参加してもらう
export function StaffJoinGuide() {
  return (
    <div data-testid="staff-guide" className="text-sm leading-relaxed text-foreground/80">
      <p>
        会社から届いた<span className="font-semibold text-foreground">招待URL</span>（メールやLINE）を開くと、参加できます。
      </p>
      <p className="mt-2">まだ届いていない時は、会社の担当者に聞いてみてください。</p>
    </div>
  );
}
