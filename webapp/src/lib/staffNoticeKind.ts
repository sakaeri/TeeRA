// スタッフのお知らせの種類（印）と、押した時に開く画面。
// お知らせの文章はアプリが作っているので、書き出しで見分ける（種類を持たない昔のお知らせも同じように出せる）。
// 会社・募集で人が書いたお知らせは、文章では見分けず、呼ぶ側が種類を決める。
export type StaffNoticeKind = "announcement" | "recruitment" | "shift" | "payslip" | "invoice" | "report" | "contract";
export type StaffNoticeLink = { href: string; label: string };

export function shiftDayHref(date: string) {
  const [y, m] = date.split("-").map(Number);
  return `/staff?y=${y}&m=${m}&day=${date}`;
}

// 文章の「12月31日」「12/31」には年が無いので、お知らせが届いた日にいちばん近い年にする
function nearestDate(month: number, day: number, createdAt: Date) {
  const created = createdAt.getTime();
  const year = new Date(created + 9 * 60 * 60 * 1000).getUTCFullYear();
  const [best] = [year - 1, year, year + 1]
    .map((y) => new Date(Date.UTC(y, month - 1, day)))
    .sort((a, b) => Math.abs(a.getTime() - created) - Math.abs(b.getTime() - created));
  return best.toISOString().slice(0, 10);
}

export function classifyStaffNotice(n: { message: string; companyId: string; createdAt: Date }): {
  kind: StaffNoticeKind;
  link: StaffNoticeLink | null;
} {
  const text = n.message;
  if (/^【給料明細が/.test(text)) return { kind: "payslip", link: { href: "/staff/payslips", label: "給料明細を見る" } };
  if (/^【請求書/.test(text)) {
    // 対象月が変わったお知らせは「10月分の請求書を…11月分に変えました」なので、後ろの月
    const months = [...text.matchAll(/(\d{4})年(\d{1,2})月分/g)].map((m) => `${m[1]}-${m[2].padStart(2, "0")}`);
    const month = /^【請求書の対象月/.test(text) ? months.at(-1) : months[0];
    return {
      kind: "invoice",
      link: { href: month ? `/staff/invoices?company=${n.companyId}&month=${month}` : "/staff/invoices", label: "請求書を見る" },
    };
  }
  const report = text.match(/^(\d{1,2})\/(\d{1,2})の業務報告を/);
  if (report) {
    return { kind: "report", link: { href: shiftDayHref(nearestDate(Number(report[1]), Number(report[2]), n.createdAt)), label: "業務報告を見る" } };
  }
  const shift = text.match(/^(\d{1,2})月(\d{1,2})日（.）.*(シフトはなくなりました|勤務先が変わりました|の出勤時間[はが])/);
  if (shift) {
    return { kind: "shift", link: { href: shiftDayHref(nearestDate(Number(shift[1]), Number(shift[2]), n.createdAt)), label: "カレンダーで見る" } };
  }
  if (/^雇用契約の|^基本給が|^「.*(の単価が|の個別の単価は)/.test(text)) {
    return { kind: "contract", link: { href: `/staff/contracts/${n.companyId}`, label: "契約を見る" } };
  }
  return { kind: "announcement", link: null };
}
