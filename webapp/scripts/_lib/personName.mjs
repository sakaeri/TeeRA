// 画面のJavaScriptが動き出す途中で入れると、入れたものが消えて送信が止まることがあるので、動き出すまで待つ
async function waitReady(field) {
  await field.waitFor();
  for (let i = 0; i < 100; i++) {
    if (await field.evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps")))) break;
    await new Promise((r) => setTimeout(r, 100));
  }
}
// 入れたものが残っているか確かめ、消えていたら入れ直す
async function fillKept(field, value) {
  for (let i = 0; i < 5; i++) {
    await field.fill(value);
    await new Promise((r) => setTimeout(r, 50));
    if ((await field.inputValue()) === value) return;
  }
}

// 氏名の「姓」「名」の2枠を埋める。つなげた時に name と同じになるように分ける
export async function fillPersonName(scope, name) {
  // 招待も登録用URLも無い登録画面には登録欄が無いので、会社の申し込み画面へ進める
  if (typeof scope.goto === "function" && new URL(scope.url()).pathname === "/register" && (await scope.getByTestId("staff-guide").count())) {
    await scope.goto("http://localhost:3000/register?as=company");
    await waitReady(scope.locator("#companyName"));
    await fillKept(scope.locator("#companyName"), "申し込み確認会社");
    await scope.fill("#phoneNumber", "03-1234-5678");
    await scope.fill("#jobTitle", "代表");
  }
  const latin = name.match(/^[\x00-\x7f]+/)?.[0] ?? "";
  const at = latin && latin.length < name.length ? latin.length : 1;
  const family = scope.locator('input[name="familyName"]');
  await waitReady(family);
  await fillKept(family, name.slice(0, at));
  await fillKept(scope.locator('input[name="givenName"]'), name.slice(at));
}
