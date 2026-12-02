// 給料明細の勤務内訳は「まとめる」だと、まとめた行（▽で開く）だけが出る。
// 1件ずつの行（tr[data-kind=...]）を触るテストは、先に全部開いておく。
// 「1件ずつ」の時（まとめた行が無い時）は何もしない。
export async function expandSalaryGroups(page, { timeout = 15000 } = {}) {
  const groups = page.getByTestId("salary-line-groups");
  try {
    await page.locator('[data-testid="salary-line-groups"], tr[data-kind]').first().waitFor({ timeout });
  } catch {
    return;
  }
  if ((await groups.count()) === 0) return;
  const closed = groups.locator('button[aria-expanded="false"]');
  while ((await closed.count()) > 0) {
    await closed.first().click();
  }
}
