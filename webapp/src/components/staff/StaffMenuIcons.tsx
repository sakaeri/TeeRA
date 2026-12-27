// スタッフのアプリの「給料明細・請求書・使い方」の入口（右上のメニューと「設定」）で使う小さなアイコン
const common = { viewBox: "0 0 20 20", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };

export function PayslipIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg {...common} className={className} aria-hidden="true">
      <rect x="3.5" y="2.5" width="13" height="15" rx="2" />
      <path d="M7 7h6M7 10h6M7 13h3.5" />
    </svg>
  );
}

export function InvoiceIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg {...common} className={className} aria-hidden="true">
      <path d="M5 2.5h7l3.5 3.5v11.5H5z" />
      <path d="M12 2.5V6h3.5M8 10.5h5M8 13.5h5" />
    </svg>
  );
}

export function HowtoIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg {...common} className={className} aria-hidden="true">
      <circle cx="10" cy="10" r="7.5" />
      <path d="M8 8a2 2 0 1 1 2.8 1.8c-.5.3-.8.7-.8 1.2v.5M10 14.2v.1" />
    </svg>
  );
}

export function CompanyIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg {...common} className={className} aria-hidden="true">
      <path d="M3.5 17.5V5l6-2.5v15M9.5 7.5h7v10M2.5 17.5h15M6 8h1M6 11h1M6 14h1M12.5 10.5h1M12.5 13.5h1" />
    </svg>
  );
}

export function SwitchIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg {...common} className={className} aria-hidden="true">
      <path d="M4 7h11l-3-3M16 13H5l3 3" />
    </svg>
  );
}

export function ChevronIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg {...common} className={className} aria-hidden="true">
      <path d="M7.5 5L12.5 10L7.5 15" />
    </svg>
  );
}

export function ShiftIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg {...common} className={className} aria-hidden="true">
      <path d="M3.5 4.5h13v12h-13zM3.5 8.5h13M7 2.5v3.5M13 2.5v3.5" />
    </svg>
  );
}

export function MegaphoneIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg {...common} className={className} aria-hidden="true">
      <path d="M3 8v4h2.5l8 3.5v-11L5.5 8zM6 12.5V16h2.5v-2.3M16 8.5v3" />
    </svg>
  );
}

export function PeopleIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg {...common} className={className} aria-hidden="true">
      <path d="M10 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM4 17c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5" />
    </svg>
  );
}

export function ReportIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg {...common} className={className} aria-hidden="true">
      <path d="M4.5 4h11v13.5h-11zM7.5 2.5h5v3h-5zM7.5 11.5l2 2 3.5-4" />
    </svg>
  );
}

export function ContractIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg {...common} className={className} aria-hidden="true">
      <path d="M15.5 10V2.5h-11v15H9M7.5 6h5M7.5 9h3M11.5 17.5l.5-2.5 4-4 2 2-4 4z" />
    </svg>
  );
}
