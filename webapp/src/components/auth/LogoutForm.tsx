"use client";

import { logoutAction } from "@/app/actions/auth";
import { thisDevicePushEndpoint } from "@/lib/pushClient";

// ログアウト。この端末へのお知らせも止める（次にログインした人の分に切り替わる）
export function LogoutForm({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <form
      className={className}
      action={async () => {
        await logoutAction(await thisDevicePushEndpoint());
      }}
    >
      {children}
    </form>
  );
}
