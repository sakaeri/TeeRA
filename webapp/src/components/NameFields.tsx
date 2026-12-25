"use client";

import { MAX_NAME_PART_LENGTH, type PersonNameInput } from "@/lib/personName";

export const EMPTY_NAME: PersonNameInput = { familyName: "", givenName: "" };

export function isNameComplete(value: PersonNameInput) {
  return value.familyName.trim() !== "" && value.givenName.trim() !== "";
}

// 氏名の入力（姓・名の2枠）。書類にも使うので、両方を必ず入れてもらう。
// autoFill は本人が自分の名前を入れる画面だけ（会社がスタッフの名前を入れる画面では候補を出さない）
export function NameFields({
  value,
  onChange,
  autoFill = false,
  autoFocus = false,
}: {
  value: PersonNameInput;
  onChange: (next: PersonNameInput) => void;
  autoFill?: boolean;
  autoFocus?: boolean;
}) {
  const field = "w-full min-w-0 rounded-lg border border-border bg-white px-3.5 py-2.5 text-sm outline-none focus:border-primary";
  return (
    <div className="grid grid-cols-2 gap-2">
      <label className="flex flex-col gap-1 text-sm text-foreground/80">
        姓
        <input
          name="familyName"
          type="text"
          required
          autoFocus={autoFocus}
          maxLength={MAX_NAME_PART_LENGTH}
          autoComplete={autoFill ? "family-name" : "off"}
          placeholder="例：山田"
          value={value.familyName}
          onChange={(e) => onChange({ ...value, familyName: e.target.value })}
          className={field}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm text-foreground/80">
        名
        <input
          name="givenName"
          type="text"
          required
          maxLength={MAX_NAME_PART_LENGTH}
          autoComplete={autoFill ? "given-name" : "off"}
          placeholder="例：太郎"
          value={value.givenName}
          onChange={(e) => onChange({ ...value, givenName: e.target.value })}
          className={field}
        />
      </label>
    </div>
  );
}
