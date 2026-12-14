// 業務委託の請求書（会社が支払明細を作る → スタッフに確認を依頼 → スタッフが発行）を画面で進めるためのテスト用の手順

// 会社：その人の支払明細（下書き）を開く
export async function openSlip(admin, month, staffUserId) {
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}&staff=${staffUserId}`);
  await admin.getByRole("heading", { name: "勤務内訳" }).waitFor();
}

// 会社：開いている支払明細で「スタッフに確認を依頼」→ 確認の「確認を依頼する」
export async function requestSlipToStaff(admin) {
  await admin.getByTestId("slip-request").click();
  await admin.getByRole("button", { name: "確認を依頼する" }).click();
  await admin.getByTestId("slip-request-pending").waitFor();
}

// スタッフ：確認を頼まれた請求書を開いて「この内容で発行する」
export async function issueAsStaff(staff, { companyId, month, sequence = 1 }) {
  await staff.goto(`http://localhost:3000/staff/invoices?month=${month}&company=${companyId}&seq=${sequence}`);
  await staff.getByTestId("staff-invoice-editor").waitFor();
  await staff.getByTestId("staff-invoice-issue").click();
  await staff.getByRole("button", { name: "発行する", exact: true }).click();
  await staff.getByText("請求書を発行しました").waitFor();
}
