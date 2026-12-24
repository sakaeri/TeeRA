import Link from "next/link";

// Teeが足りずにできなかった時の案内（チャージ画面への入口つき）
export function TeeShortageNotice({ children }: { children: React.ReactNode }) {
  return (
    <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900" role="alert" data-testid="tee-shortage">
      <p className="font-semibold">Teeの残高が足りません</p>
      <p className="mt-1 text-xs">{children}</p>
      <Link
        href="/company/wallet"
        className="mt-3 inline-block rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
      >
        Teeをチャージする
      </Link>
    </div>
  );
}
