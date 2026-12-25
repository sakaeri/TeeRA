"use client";

import { useState } from "react";
import type { FormState } from "@/app/actions/auth";

// 会社としての申し込みで入れてもらう、会社名と電話番号
export function CompanyApplicationFields({ errors }: { errors?: NonNullable<FormState>["errors"] }) {
  // 送信の後にフォームが空に戻っても、入れたものが消えないように持っておく
  const [companyName, setCompanyName] = useState("");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [isManager, setIsManager] = useState(false);
  const field = "rounded-lg border border-border bg-white px-3.5 py-2.5 text-sm outline-none focus:border-primary";
  return (
    <>
      <div className="flex flex-col gap-1">
        <label htmlFor="companyName" className="text-sm text-foreground/80">
          会社名・事業所名
        </label>
        <input
          id="companyName"
          name="companyName"
          type="text"
          required
          maxLength={100}
          autoComplete="organization"
          value={companyName}
          onChange={(e) => setCompanyName(e.target.value)}
          placeholder="例：株式会社サンプル"
          className={field}
        />
        {errors?.companyName ? <p className="text-xs text-red-600">{errors.companyName[0]}</p> : null}
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="phoneNumber" className="text-sm text-foreground/80">
          会社の電話番号
        </label>
        <input
          id="phoneNumber"
          name="phoneNumber"
          type="tel"
          required
          autoComplete="tel"
          value={phoneNumber}
          onChange={(e) => setPhoneNumber(e.target.value)}
          placeholder="例：03-1234-5678"
          className={field}
        />
        <p className="text-xs text-muted">会社の基本情報に入ります（後から変えられます）。</p>
        {errors?.phoneNumber ? <p className="text-xs text-red-600">{errors.phoneNumber[0]}</p> : null}
      </div>
      <label className="flex items-start gap-2 rounded-lg bg-background px-3 py-2.5 text-sm">
        <input
          type="checkbox"
          name="isCompanyManager"
          required
          checked={isManager}
          onChange={(e) => setIsManager(e.target.checked)}
          className="mt-0.5 h-4 w-4 shrink-0"
        />
        <span>
          この会社の代表者か、スタッフの管理を任された者です
          {errors?.isCompanyManager ? <span className="mt-1 block text-xs text-red-600">{errors.isCompanyManager[0]}</span> : null}
        </span>
      </label>
    </>
  );
}
