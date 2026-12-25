// 氏名の「姓」「名」の2枠を埋める。つなげた時に name と同じになるように分ける
export async function fillPersonName(scope, name) {
  const latin = name.match(/^[\x00-\x7f]+/)?.[0] ?? "";
  const at = latin && latin.length < name.length ? latin.length : 1;
  await scope.locator('input[name="familyName"]').fill(name.slice(0, at));
  await scope.locator('input[name="givenName"]').fill(name.slice(at));
}
