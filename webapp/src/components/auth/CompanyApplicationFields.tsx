"use client";

import { useState } from "react";
import type { FormState } from "@/app/actions/auth";

// 会社としての申し込みで入れてもらう、会社名・電話番号・役職。
// 一般のスタッフには役職が無いので、間違えて会社として申し込もうとした人がここで気づける
export function CompanyApplicationFields({ errors }: { errors?: NonNullable<FormState>["errors"] }) {
  // 送信の後にフォームが空に戻っても、入れたものが消えないように持っておく
  const [companyName, setCompanyName] = useState("");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [jobTitle, setJobTitle] = useState("");
  const field = "rounded-lg border border-border bg-white px-3.5 py-2.5 text-sm outline-none focus:border-primary";
  return (
    <>
      <div className="flex flex-col gap-1">
        <label htmlFor="companyName" className="text-sm text-foreground/80">
          会社名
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
          電話番号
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
        {errors?.phoneNumber ? <p className="text-xs text-red-600">{errors.phoneNumber[0]}</p> : null}
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="jobTitle" className="text-sm text-foreground/80">
          役職
        </label>
        <input
          id="jobTitle"
          name="jobTitle"
          type="text"
          required
          maxLength={50}
          autoComplete="organization-title"
          placeholder="例：代表、店長、人事担当"
          value={jobTitle}
          onChange={(e) => setJobTitle(e.target.value)}
          className={field}
        />
        {errors?.jobTitle ? <p className="text-xs text-red-600">{errors.jobTitle[0]}</p> : null}
      </div>
    </>
  );
}
