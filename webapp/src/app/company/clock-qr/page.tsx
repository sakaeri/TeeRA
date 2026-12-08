import Link from "next/link";
import { headers } from "next/headers";
import QRCode from "qrcode";
import { requireCompanyAdminOrEditor } from "@/lib/auth/session";
import { ClockQrPrintButtons } from "@/components/company/ClockQrPrintButtons";

// 会社に1つの「打刻用QR」。印刷して職場に貼っておくと、スタッフがスマホのカメラで読み取るだけで
// 打刻できる（/staff/clock/<会社> → タイムカードの今日のシフト。画面が開いたら勤務開始・勤務終了を記録する）。
async function appOrigin() {
  if (process.env.NEXTAUTH_URL) return process.env.NEXTAUTH_URL.replace(/\/$/, "");
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}

export default async function ClockQrPage() {
  const { membership } = await requireCompanyAdminOrEditor();
  const url = `${await appOrigin()}/staff/clock/${membership.companyId}`;
  const png = await QRCode.toDataURL(url, { margin: 2, width: 1024, errorCorrectionLevel: "M" });

  return (
    <main className="mx-auto w-full max-w-xl px-4 py-8 sm:px-8 print:max-w-none print:p-0">
      <Link href="/company/settings" className="print-hide mb-4 inline-block py-2 text-sm text-primary underline">
        ← 設定に戻る
      </Link>
      <div className="flex flex-col items-center gap-5 rounded-2xl border border-border bg-white p-8 text-center print:border-0 print:p-0 print:pt-16">
        <p className="font-serif-jp text-2xl font-bold text-primary print:text-4xl">{membership.companyName}</p>
        <p className="text-lg font-bold print:text-3xl">打刻用QR</p>
        {/* SVGではなく画像にしておくと、スマホで長押しして保存できる */}
        {/* eslint-disable-next-line @next/next/no-img-element -- その場で作ったQRのdata URL */}
        <img
          src={png}
          alt="打刻用QR"
          className="w-64 max-w-full sm:w-80 print:w-[120mm]"
          data-testid="clock-qr-image"
          data-url={url}
        />
        <p className="text-sm leading-relaxed print:text-xl">
          出勤した時・帰る時に、
          <br />
          スマホのカメラで読み取ってください。
        </p>
        <p className="text-xs text-muted print:text-base">TeeRA にログインしたことがあるスマホで読み取ってください。</p>
      </div>
      <ClockQrPrintButtons pngDataUrl={png} fileName="TeeRA-clock-qr.png" />
    </main>
  );
}
