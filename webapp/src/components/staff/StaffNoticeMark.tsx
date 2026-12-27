import { ContractIcon, InvoiceIcon, MegaphoneIcon, PayslipIcon, PeopleIcon, ReportIcon, ShiftIcon } from "@/components/staff/StaffMenuIcons";
import type { StaffNoticeKind } from "@/lib/staffNoticeKind";

export const NOTICE_KIND: Record<StaffNoticeKind, { label: string; Icon: (props: { className?: string }) => React.ReactNode; markClass: string; textClass: string }> = {
  announcement: { label: "お知らせ", Icon: MegaphoneIcon, markClass: "bg-amber-100 text-amber-800", textClass: "text-amber-800" },
  recruitment: { label: "募集", Icon: PeopleIcon, markClass: "bg-violet-100 text-violet-800", textClass: "text-violet-800" },
  shift: { label: "シフト", Icon: ShiftIcon, markClass: "bg-sky-100 text-sky-800", textClass: "text-sky-800" },
  payslip: { label: "給料明細", Icon: PayslipIcon, markClass: "bg-emerald-100 text-emerald-800", textClass: "text-emerald-800" },
  invoice: { label: "請求書", Icon: InvoiceIcon, markClass: "bg-teal-100 text-teal-800", textClass: "text-teal-800" },
  report: { label: "業務報告", Icon: ReportIcon, markClass: "bg-orange-100 text-orange-800", textClass: "text-orange-800" },
  contract: { label: "契約・単価", Icon: ContractIcon, markClass: "bg-stone-200 text-stone-700", textClass: "text-stone-700" },
};

// 何のお知らせかを、色とマークで見分ける丸い印
export function StaffNoticeMark({ kind, small = false }: { kind: StaffNoticeKind; small?: boolean }) {
  const { Icon, markClass } = NOTICE_KIND[kind];
  return (
    <span data-notice-kind={kind} className={`flex shrink-0 items-center justify-center rounded-full ${small ? "h-5 w-5" : "h-9 w-9"} ${markClass}`}>
      <Icon className={small ? "h-3 w-3" : "h-5 w-5"} />
    </span>
  );
}
