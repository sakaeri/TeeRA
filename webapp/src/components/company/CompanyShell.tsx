"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { logoutAction } from "@/app/actions/auth";
import { useClickOutside } from "@/lib/useClickOutside";
import { PushNotificationPrompt } from "@/components/PushNotificationPrompt";

const NAV = [
  { href: "/company", label: "ダッシュボード", mobileLabel: "ホーム" },
  { href: "/company/calendar", label: "シフトカレンダー", mobileLabel: "カレンダー" },
  { href: "/company/roster", label: "スタッフ名簿", mobileLabel: "名簿" },
  {
    href: "/company/payroll",
    label: "給料明細/請求書",
    mobileLabel: "給与/請求",
    matchPrefixes: ["/company/payroll", "/company/invoices", "/company/finance"],
  },
  { href: "/company/settings", label: "設定", mobileLabel: "設定" },
];

// リーダーの権限は自チームのシフト作成のみ — シフトカレンダー以外の
// ナビゲーションは出さない（各ページ側もURL直打ち対策でリダイレクトする
// ので、こちらは「迷わないための」表示上の出し分け）。
const LEADER_ONLY_NAV = NAV.filter((item) => item.href === "/company/calendar");

function isNavItemActive(item: (typeof NAV)[number], pathname: string) {
  return item.matchPrefixes
    ? item.matchPrefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`))
    : pathname === item.href;
}

function todayLabel() {
  const d = new Date();
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

export function CompanyShell({
  companyName,
  userName,
  userEmail,
  roleLabel,
  teeBalance,
  hasMultipleCompanies,
  showStaffScreenLink,
  leaderOnly,
  navBadges = {},
  children,
}: {
  companyName: string;
  userName: string;
  userEmail: string;
  roleLabel: string;
  teeBalance: number;
  hasMultipleCompanies: boolean;
  showStaffScreenLink: boolean;
  leaderOnly: boolean;
  // メニューの右上に出す数字（例：給与/請求に、届いて確認待ちの請求書の数）
  navBadges?: Record<string, number>;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const [profileOpen, setProfileOpen] = useState(false);
  const profileRef = useClickOutside<HTMLDivElement>(profileOpen, () => setProfileOpen(false));
  const initial = userName.slice(0, 1);
  const nav = leaderOnly ? LEADER_ONLY_NAV : NAV;

  return (
    <div className="flex min-h-full flex-1 flex-col print:block">
      <header className="print-hide sticky top-0 z-[15] flex flex-wrap items-center justify-between gap-3 border-b-2 border-accent app-header-safe bg-primary px-4 pb-3 pt-[calc(0.75rem+env(safe-area-inset-top)*1.5)] text-primary-foreground sm:gap-6 sm:px-6 sm:pt-3">
        <div className="flex items-center gap-2 sm:gap-4">
          <div className="font-serif-jp text-lg font-bold tracking-wide">TeeRA</div>
          <span className="hidden text-xs opacity-70 sm:inline">{todayLabel()}</span>
        </div>
        <div className="flex items-center gap-2 text-sm sm:gap-3">
          <span className="inline-block max-w-[32vw] truncate rounded-full bg-white/10 px-3 py-1.5 text-xs sm:max-w-[40vw]">
            {companyName} ・ {roleLabel}
          </span>
          <Link
            href="/company/wallet"
            className="flex items-center gap-1.5 rounded-full bg-accent px-3 py-1.5 text-xs font-semibold text-primary"
          >
            <span className="flex h-4 w-4 items-center justify-center rounded-full bg-primary text-[10px] text-primary-foreground">
              T
            </span>
            {teeBalance.toLocaleString()} Tee
          </Link>
          <div className="relative" ref={profileRef}>
            <button
              type="button"
              aria-label="プロフィールメニュー"
              onClick={() => setProfileOpen((v) => !v)}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-white/90 font-serif-jp font-bold text-primary"
            >
              {initial}
            </button>
            {profileOpen ? (
              <div className="absolute right-0 z-30 mt-2 w-64 max-w-[calc(100vw-2rem)] rounded-xl bg-white p-4 text-foreground shadow-lg sm:w-72">
                <div className="mb-3 flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary font-serif-jp font-bold text-primary-foreground">
                      {initial}
                    </span>
                    <div className="min-w-0">
                      <p className="font-semibold">{userName}</p>
                      <p className="break-all text-xs text-muted">{userEmail}</p>
                    </div>
                  </div>
                  <Link
                    href="/account"
                    aria-label="アカウント設定"
                    title="アカウント設定"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted hover:bg-background hover:text-primary"
                  >
                    <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4">
                      <path
                        d="M13.5 3.5l3 3L7 16H4v-3l9.5-9.5z"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </Link>
                </div>
                {showStaffScreenLink ? (
                  <Link
                    href="/staff"
                    className="mb-3 block rounded-lg border border-border px-4 py-2 text-center text-sm text-foreground hover:border-primary"
                  >
                    スタッフ画面へ
                  </Link>
                ) : null}
                {hasMultipleCompanies ? (
                  <Link
                    href="/home?switch=1"
                    className="mb-3 block rounded-lg border border-border px-4 py-2 text-center text-sm text-foreground hover:border-primary"
                  >
                    会社を切り替える
                  </Link>
                ) : null}
                <form action={logoutAction}>
                  <button
                    type="submit"
                    className="w-full rounded-lg bg-red-50 px-4 py-2 text-sm text-red-700"
                  >
                    ログアウト
                  </button>
                </form>
              </div>
            ) : null}
          </div>
        </div>
      </header>

      <PushNotificationPrompt />

      {/*
        デスクトップ用サイドバーをDOM上ではモバイル用タブバーより先に置く
        （見た目の並び順はorderユーティリティで制御）。テキストベースの
        既存スモークテスト（page.click("text=設定")等）はDOM順で最初に
        一致した要素を対象にするため、先に書かれた方が可視状態のサイド
        バー側になり、既存テストの挙動を変えずに済む。
      */}
      <div className="order-2 flex flex-1 flex-col sm:flex-row print:block">
        <nav className="print-hide hidden w-52 shrink-0 bg-primary py-6 text-primary-foreground sm:block">
          {nav.map((item) => {
            const active = isNavItemActive(item, pathname);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex items-center gap-2 px-6 py-3 text-sm ${
                  active ? "bg-white/10 font-semibold" : "opacity-80 hover:opacity-100"
                }`}
              >
                {active ? <span className="h-1.5 w-1.5 rounded-full bg-accent" /> : <span className="w-1.5" />}
                {item.label}
                <NavBadge count={navBadges[item.href] ?? 0} />
              </Link>
            );
          })}
        </nav>
        <div className="flex flex-1 flex-col bg-background print:block print:bg-white">{children}</div>
      </div>

      <nav className="print-hide order-1 flex items-stretch justify-around border-b border-accent/60 bg-primary text-primary-foreground sm:hidden">
        {nav.map((item) => {
          const active = isNavItemActive(item, pathname);
          return (
            <Link
              key={item.href}
              href={item.href}
              className={`flex-1 px-1 py-2.5 text-center text-[11px] font-medium ${
                active ? "border-b-2 border-accent bg-white/10" : "opacity-75"
              }`}
            >
              <span className="relative inline-block">
                {item.mobileLabel}
                <NavBadge count={navBadges[item.href] ?? 0} floating />
              </span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

// メニューの赤い丸の数字。0件の時は出さない
function NavBadge({ count, floating = false }: { count: number; floating?: boolean }) {
  if (count <= 0) return null;
  return (
    <span
      data-testid="nav-badge"
      aria-label={`${count}件`}
      className={`${
        floating ? "absolute -right-3 -top-2" : "ml-auto"
      } flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold leading-none text-white`}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}
