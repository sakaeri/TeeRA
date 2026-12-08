import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { verifySession, ACTIVE_COMPANY_COOKIE } from "@/lib/auth/session";
import { prisma } from "@/lib/prisma";

// 会社の「打刻用QR」の行き先。スマホのカメラで読み取ると、その会社の今日のシフトを
// 一番上に出した打刻画面（タイムカード）を開く。ログインしていなければログイン画面を
// 通ってここに戻る（ログイン後の戻り先はパスだけ覚えるので、会社はパスに入れている）。
// 複数の会社で働いている人でも、読み取った会社として打刻画面を開けるよう、使う会社を切り替える。
// 打刻は画面が開いてから行う（StaffTimecardViewのQrPunchPanel）。
export async function GET(request: Request, { params }: RouteContext<"/staff/clock/[companyId]">) {
  const { companyId } = await params;
  const { userId } = await verifySession();
  const membership = await prisma.companyMembership.findFirst({
    where: { userId, companyId },
    select: { role: true, canWorkShifts: true },
  });
  const target = new URL("/staff/timecard", request.url);
  target.searchParams.set("focus", "today");
  target.searchParams.set("qr", "1");
  if (membership && (membership.role === "STAFF" || membership.canWorkShifts)) {
    target.searchParams.set("c", companyId);
    // 読み取った時刻。画面が開いてから、この印があれば打刻する（URLを開いただけでは打刻しない。
    // 履歴から開き直した時などに、もう一度打刻しないよう時刻で区別する）
    target.searchParams.set("scan", String(Date.now()));
    const store = await cookies();
    store.set(ACTIVE_COMPANY_COOKIE, companyId, { httpOnly: true, sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 365 });
  }
  return NextResponse.redirect(target);
}
