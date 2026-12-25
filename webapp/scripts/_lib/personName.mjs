// 氏名の「姓」「名」の2枠を埋める。つなげた時に name と同じになるように分ける
export async function fillPersonName(scope, name) {
  // 招待も登録用URLも無い登録画面には登録欄が無いので、会社の申し込み画面へ進める
  if (typeof scope.goto === "function" && new URL(scope.url()).pathname === "/register" && (await scope.getByTestId("staff-guide").count())) {
    await scope.goto("http://localhost:3000/register?as=company");
    await scope.fill("#companyName", "申し込み確認会社");
    await scope.fill("#phoneNumber", "03-1234-5678");
    await scope.check('[name="isCompanyManager"]');
  }
  const latin = name.match(/^[\x00-\x7f]+/)?.[0] ?? "";
  const at = latin && latin.length < name.length ? latin.length : 1;
  await scope.locator('input[name="familyName"]').fill(name.slice(0, at));
  await scope.locator('input[name="givenName"]').fill(name.slice(at));
}
