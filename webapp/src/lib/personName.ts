// 人の氏名。名字だけの登録を防ぐため、姓と名を別々の枠で受け取り、両方そろわないと保存しない。
// 保存は今まで通り1つの氏名（User.name）。日本の名前は「山田太郎」とつなげ、
// ローマ字などの名は読みにくいので「Smith John」と間を空ける。

export const MAX_NAME_PART_LENGTH = 50;

export type PersonNameInput = { familyName: string; givenName: string };

const cleanPart = (value: unknown) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, MAX_NAME_PART_LENGTH) : "";

// そろっていなければnull
export function joinPersonName(input: { familyName?: unknown; givenName?: unknown }): string | null {
  const family = cleanPart(input.familyName);
  const given = cleanPart(input.givenName);
  if (!family || !given) return null;
  const japanese = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々]/u.test(given);
  return japanese ? `${family}${given}` : `${family} ${given}`;
}
