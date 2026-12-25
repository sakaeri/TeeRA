"use client";

import { useEffect, useState } from "react";
import { listFutureShiftsAction } from "@/app/company/actions";

const md = (ymd: string) => {
  const [, m, d] = ymd.split("-").map(Number);
  return `${m}/${d}`;
};

// 契約の終了・配属解除の確認画面に出す「この先のシフトが◯件あります」と、一緒に取り消すチェック。予定が無ければ何も出さない
export function FutureShiftsNote({
  staffUserId,
  companyRelationshipId,
  endingContractId,
  checked,
  onChange,
}: {
  staffUserId: string;
  companyRelationshipId?: string;
  endingContractId?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const [data, setData] = useState<{ dates: string[]; othersCount: number } | null>(null);
  useEffect(() => {
    let active = true;
    listFutureShiftsAction({ staffUserId, companyRelationshipId, endingContractId })
      .then((d) => active && setData(d))
      .catch((err) => console.error("[future-shifts] load failed", err));
    return () => {
      active = false;
    };
  }, [staffUserId, companyRelationshipId, endingContractId]);

  if (!data || (data.dates.length === 0 && data.othersCount === 0)) return null;
  return (
    <div className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="future-shifts-note">
      {data.dates.length > 0 ? (
        <>
          <p>
            この先のシフトが{data.dates.length}件あります（{data.dates.slice(0, 3).map(md).join("・")}
            {data.dates.length > 3 ? "…" : ""}）
          </p>
          <label className="mt-1.5 flex items-center gap-2 font-semibold">
            <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4" />
            シフトもまとめて取り消す
          </label>
        </>
      ) : (
        <p>この先のシフトが{data.othersCount}件あります。取り消しは派遣会社に連絡してください。</p>
      )}
    </div>
  );
}
