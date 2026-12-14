// 業務委託の請求書（会社が下書き → スタッフが確認して発行）を画面で進めるためのテスト用の手順

// 会社：給料明細の画面から、その人の請求書（下書き）を開く
export async function openCompanyInvoice(admin, month, staffUserId) {
  await admin.goto(`http://localhost:3000/company/payroll?month=${month}&contractorInvoice=${staffUserId}`);
  const editor = admin.getByTestId("staff-invoice-editor");
  await editor.waitFor();
  return editor;
}

// 会社：開いている下書きで「スタッフに確認を依頼」→ 確認の「確認を依頼する」
export async function requestFromCompanyEditor(admin) {
  await admin.getByTestId("company-invoice-request").click();
  await admin.getByRole("button", { name: "確認を依頼する" }).click();
  await admin.getByTestId("company-invoice-requested").waitFor();
}

// スタッフ：確認を頼まれた請求書を開いて「この内容で発行する」
export async function issueAsStaff(staff, { companyId, month, sequence = 1 }) {
  await staff.goto(`http://localhost:3000/staff/invoices?month=${month}&company=${companyId}&seq=${sequence}`);
  await staff.getByTestId("staff-invoice-editor").waitFor();
  await staff.getByTestId("staff-invoice-issue").click();
  await staff.getByRole("button", { name: "発行する", exact: true }).click();
  await staff.getByText("請求書を発行しました").waitFor();
}
