import { prisma } from "@/lib/prisma";

// 確認に使う会社一式。行のIDは「会社の印-種類」（例：A-invoice-draft）、見えてはいけない文字は「A秘【種類】」にして、
// 変わった行・画面に出た文字がどの会社の何なのかを、名前だけで分かるようにする

const DAY = 24 * 3600e3;
const jstToday = new Date(new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10) + "T00:00:00.000Z");
export const day = (n) => new Date(jstToday.getTime() + n * DAY);
export const ymd = (d) => d.toISOString().slice(0, 10);
export const month = (n) => {
  const d = new Date(Date.UTC(jstToday.getUTCFullYear(), jstToday.getUTCMonth() + n, 1));
  return d.toISOString().slice(0, 7);
};
export const inMonth = (n, d) => new Date(`${month(n)}-${String(d).padStart(2, "0")}T00:00:00.000Z`);
export const secret = (w, kind) => `${w}秘【${kind}】`;
// 会社ごとに違う、ほかでは出てこない金額
export const wageOf = (w) => ({ A: 17171, B: 27272 })[w];
export const billOf = (w) => ({ A: 37373, B: 47474 })[w];

const user = (id, name) => prisma.user.create({ data: { id, email: `${id.toLowerCase()}@guard.example`, name, passwordHash: "x", emailVerified: true } });
const member = (companyId, userId, role = "STAFF", extra = {}) =>
  prisma.companyMembership.create({ data: { id: `${companyId}-m-${userId}`, companyId, userId, role, ...extra } });

export async function seedCompany(w) {
  const c = `${w}-co`;
  const s = (kind) => secret(w, kind);
  const bank = { bankName: s("口座"), branchName: "本店", accountType: "普通", accountNumber: w === "A" ? "7654321" : "8765432", accountHolderName: s("口座") };
  await prisma.company.create({ data: { id: c, name: `${w}社`, agencyEnabled: true, planTier: "PRO", teeBalance: 100, notificationEmail: `${w}@guard.example`, ...bank } });
  await user(`${w}-admin`, `${w}社の管理者`);
  await member(c, `${w}-admin`, "COMPANY_ADMIN");
  await user(`${w}-editor`, `${w}社の編集者`);
  await member(c, `${w}-editor`, "COMPANY_EDITOR");
  for (const n of [1, 2]) {
    await prisma.team.create({ data: { id: `${w}-team${n}`, companyId: c, name: `${w}チーム${n}` } });
    await user(`${w}-mgr${n}`, `${w}マネージャー${n}`);
    await member(c, `${w}-mgr${n}`);
    await prisma.teamMembership.create({ data: { id: `${w}-tm-mgr${n}`, teamId: `${w}-team${n}`, userId: `${w}-mgr${n}`, role: "TEAM_MANAGER" } });
    await user(`${w}-staff${n}`, s(`スタッフ${n}`));
    await member(c, `${w}-staff${n}`, "STAFF", { address: s("住所"), phoneNumber: "090", hireDate: new Date("2024-01-01"), paidLeaveBalance: 10, nextPaidLeaveGrantDate: day(30), payslipEConsentAt: new Date(), ...bank });
    await prisma.teamMembership.create({ data: { id: `${w}-tm-staff${n}`, teamId: `${w}-team${n}`, userId: `${w}-staff${n}`, role: "TEAM_MEMBER" } });
  }
  await user(`${w}-leader1`, `${w}リーダー1`);
  await member(c, `${w}-leader1`);
  await prisma.teamMembership.create({ data: { id: `${w}-tm-leader1`, teamId: `${w}-team1`, userId: `${w}-leader1`, role: "TEAM_LEADER" } });
  await prisma.user.create({ data: { id: `${w}-proxy`, email: `${w}-proxy@guard.example`, name: s("仮スタッフ"), isProxy: true } });
  await member(c, `${w}-proxy`);

  const rel = (id, extra) => prisma.companyRelationship.create({ data: { id: `${w}-rel-${id}`, ownerCompanyId: c, agencyCompanyId: c, workLocation: s("勤務地"), emergencyContact: s("緊急連絡先"), clientAddress: s("依頼主の住所"), ...extra } });
  await rel("proxy", { proxyName: s("仮の依頼主") });
  await rel("empty", { proxyName: s("使っていない依頼主") });
  await prisma.teamClientRelationship.create({ data: { id: `${w}-tc1`, teamId: `${w}-team1`, companyRelationshipId: `${w}-rel-proxy` } });
  await prisma.companyRelationship.create({ data: { id: `${w}-rel-agency`, ownerCompanyId: c, clientCompanyId: c, proxyName: s("仮の派遣会社") } });
}

// 会社の中身（シフト・報告・契約・給料・請求など）。staffは対象のスタッフ、relは勤務先の取引先
export async function seedContents(w, { staff = `${w}-staff1`, team = `${w}-team1`, rel = `${w}-rel-proxy`, tag = "", contracts = true } = {}) {
  const c = `${w}-co`;
  // tagを付けた一式は、見えた時にどの一式か分かるよう、文字にも印を付ける
  const s = (kind) => secret(w, tag ? `${kind}：${tag}` : kind);
  const id = (k) => `${w}-${tag}${k}`;
  const wage = wageOf(w);
  const bill = billOf(w);
  const from = new Date("2025-01-01");
  const task = `${w}作業`;
  await prisma.staffPlacement.create({ data: { id: id("placement"), staffUserId: staff, companyRelationshipId: rel } });
  if (contracts) {
    const base = { companyId: c, employmentType: "PART_TIME", jobDescription: s("契約の業務"), wageType: "DAILY", wageAmount: wage, contractStartDate: from };
    await prisma.contractTemplate.create({ data: { id: id("tpl-locked"), title: s("契約書"), status: "LOCKED", ...base } });
    await prisma.contractTemplate.create({ data: { id: id("tpl"), title: s("契約のひな形"), ...base } });
    await prisma.staffContract.create({ data: { id: id("contract"), templateId: id("tpl-locked"), staffUserId: staff, wageAmountSnapshot: wage, contractStartDate: from, consentedAt: from, status: "ACTIVE", partyAddress: s("住所"), wageVersions: { create: { id: id("cwage"), wageAmount: wage, effectiveFrom: from } } } });
    await prisma.staffContract.create({ data: { id: id("contract-ended"), templateId: id("tpl-locked"), staffUserId: `${w}-proxy`, wageAmountSnapshot: wage, contractStartDate: from, contractEndDate: new Date("2025-02-28"), consentedAt: from, status: "ENDED" } });
    await prisma.contractTemplate.create({ data: { id: id("tpl-locked1"), title: s("契約書"), status: "LOCKED", requireIdDocument: false, requireBankInfo: false, ...base } });
    await prisma.staffContract.create({ data: { id: id("contract-pending1"), templateId: id("tpl-locked1"), staffUserId: staff, wageAmountSnapshot: wage, contractStartDate: day(30) } });
    await prisma.staffContract.create({ data: { id: id("contract-pending"), templateId: id("tpl-locked"), staffUserId: `${w}-staff2`, wageAmountSnapshot: wage, contractStartDate: from } });
  }
  await prisma.companyPlacementRate.create({ data: { id: id("prate"), companyId: c, companyRelationshipId: rel, taskName: task, versions: { create: { id: id("pratev"), wageType: "DAILY", amount: bill, effectiveFrom: from } } } });
  await prisma.companyPlacementRate.create({ data: { id: id("prate-unused"), companyId: c, companyRelationshipId: rel, taskName: `${w}未使用` } });
  await prisma.staffTaskRate.create({ data: { id: id("srate"), companyId: c, staffUserId: staff, companyRelationshipId: rel, taskName: task, versions: { create: [{ id: id("sratev"), wageType: "DAILY", amount: wage, effectiveFrom: from }, { id: id("sratev2"), wageType: "DAILY", amount: wage, effectiveFrom: day(40) }] } } });
  await prisma.staffTaskRate.create({ data: { id: id("srate-unused"), companyId: c, staffUserId: staff, companyRelationshipId: rel, taskName: `${w}未使用の単価` } });
  await prisma.clientCancelRule.create({ data: { id: id("crule"), companyId: c, companyRelationshipId: rel, cancelPolicy: "FEE_AFTER_DEADLINE", cancelDeadlineDaysBefore: 30, cancelDeadlineTime: "12:00", cancelFeeAmount: bill } });
  for (const [k, usage] of [["allow", "SHIFT"], ["item", "INVOICE"]])
    await prisma.allowance.create({ data: { id: id(k), companyId: c, name: s("手当"), usage, staffAmount: 700, billToClient: true, clientAmount: 900 } });

  const shift = (k, date, extra = {}) => prisma.shift.create({ data: { id: id(k), companyId: c, teamId: team, staffUserId: staff, source: "CLIENT", companyRelationshipId: rel, taskName: task, date, startTime: "09:00", endTime: "18:00", createdVia: "ASSIGN", createdByCompanyId: c, ...extra } });
  const report = (k, date, extra = {}) =>
    prisma.workReport.create({ data: { id: id(`rep-${k}`), shiftId: id(`shift-${k}`), staffUserId: staff, outcome: "WORKED", clockIn: new Date(date.getTime()), clockOut: new Date(date.getTime() + 9 * 3600e3), breakMinutes: 60, computedMinutes: 480, taskName: task, submittedAt: new Date(), comment: s("報告のコメント"), ...extra } });
  await shift("shift-future", day(5));
  await shift("shift-future2", day(6), { source: "INHOUSE", companyRelationshipId: null });
  await shift("shift-today", day(0));
  await shift("shift-billed", inMonth(-2, 14), { clientBilledManuallyAt: new Date() });
  await shift("shift-unreported", day(-2));
  // 勤務中（QRで出勤を押した所）
  await shift("shift-working", day(0), { startTime: "19:00", endTime: "23:00" });
  await prisma.workReport.create({ data: { id: id("rep-working"), shiftId: id("shift-working"), staffUserId: staff, outcome: "WORKED", clockIn: new Date(Date.now() - 60e3), clockInPunchedAt: new Date(), clockInVia: "QR" } });
  const reports = [["pending", -3, {}], ["confirm", -4, { approvalStatus: "NEEDS_CONFIRMATION", correctedByUserId: `${w}-admin`, correctedAt: new Date() }], ["rejected", -5, { approvalStatus: "REJECTED", rejectionReason: s("差し戻し") }]];
  for (const [k, n, extra] of reports) {
    await shift(`shift-${k}`, day(n));
    await report(k, day(n), extra);
  }
  // 前の前の月（発行済み）と、前の月（下書き）の勤務
  const approved = { approvalStatus: "APPROVED", approvedAt: new Date(), approverUserId: `${w}-admin` };
  for (const [k, date] of [["old", inMonth(-2, 10)], ["last", inMonth(-1, 10)], ["last2", inMonth(-1, 11)], ["missed", inMonth(-2, 12)]]) {
    await shift(`shift-${k}`, date);
    await report(k, date, approved);
  }
  await prisma.shiftAllowance.create({ data: { id: id("sallow"), shiftId: id("shift-last"), allowanceId: id("allow"), amount: 700, clientAmount: 900 } });
  await shift("shift-cancelled", inMonth(-1, 12), { status: "CANCELLED" });
  await prisma.shiftCancellation.create({ data: { id: id("cancel"), shiftId: id("shift-cancelled"), cancelledByCompanyId: c, feeAmount: 5000, note: s("キャンセルのメモ"), source: "CLIENT_REPORTED" } });
  await prisma.shiftRequest.create({ data: { id: id("req"), staffUserId: staff, companyId: c, teamId: team, desire: "WORK", dates: [day(12), day(13)], note: s("希望のメモ") } });
  await prisma.shiftRequest.create({ data: { id: id("req-off"), staffUserId: staff, companyId: c, teamId: team, desire: "OFF", dates: [day(14)] } });

  // 給料明細・支払明細・業務委託の請求書
  const snap = { lines: [], note: s("明細のメモ"), staffName: "x", total: wage };
  const slip = (k, m, status, extra = {}) => prisma.salarySlip.create({ data: { id: id(`slip-${k}`), companyId: c, staffUserId: staff, targetMonth: m, status, note: s("明細のメモ"), deductions: [{ id: "d1", label: s("控除"), amount: 100 }], removedDeductions: [{ id: "d2", label: s("控除"), amount: 100 }], excludedLineKeys: ["deduction:auto-x|x"], excludedShiftIds: [id("shift-last2")], ...extra } });
  await slip("issued", month(-2), "ISSUED", { lines: { create: { id: id("sline-old"), shiftId: id("shift-old"), kind: "SHIFT", description: ymd(inMonth(-2, 10)), hours: 8, rate: wage, amount: wage } }, issues: { create: { id: id("slipissue"), companyId: c, targetMonth: month(-2), snapshot: snap, chargedTee: false } } });
  await slip("draft", month(-1), "DRAFT", { lines: { create: [{ id: id("sline"), shiftId: id("shift-last"), kind: "SHIFT", description: ymd(inMonth(-1, 10)), hours: 8, rate: wage, amount: wage }, { id: id("sline-custom"), kind: "CUSTOM", description: s("手入力の行"), hours: 1, rate: 500, amount: 500 }] } });
  await prisma.salarySlipIssue.create({ data: { id: id("slipissue-new"), salarySlipId: id("slip-issued"), companyId: c, targetMonth: month(-2), snapshot: snap, chargedTee: false, issuedAt: day(1) } });
  await slip("revising", month(-3), "DRAFT", { issues: { create: { id: id("slipissue2"), companyId: c, targetMonth: month(-3), snapshot: snap, chargedTee: false } } });
  const sinv = (k, m, status, extra = {}) =>
    prisma.staffInvoice.create({ data: { id: id(`sinv-${k}`), companyId: c, staffUserId: staff, targetMonth: m, status, note: s("請求書のメモ"), issuerName: s("請求者"), total: wage, workSubtotal: wage, submittedAt: new Date(), messages: { create: { id: id(`sinvm-${k}`), author: "STAFF", kind: "SUBMIT", body: s("やりとり") } }, ...extra } });
  await sinv("submitted", month(-5), "SUBMITTED", { openedAt: new Date(), chargeSettledAt: new Date() });
  await sinv("approved", month(-6), "APPROVED", { openedAt: new Date(), reviewedAt: new Date() });
  await sinv("requested", month(-7), "REQUESTED", { requestedAt: new Date() });
  await sinv("unopened", month(-8), "SUBMITTED");

  // 依頼主への請求書
  const inv = (k, m, status, extra = {}) => prisma.invoice.create({ data: { id: id(`inv-${k}`), issuingCompanyId: c, companyRelationshipId: rel, periodLabel: m, status, dueDate: day(20), note: s("請求書の備考"), excludedShiftIds: [id("shift-last2")], ...extra } });
  const isnap = { lines: [], note: s("請求書の備考") };
  await inv("issued", month(-2), "ISSUED", { invoicedShiftIds: [id("shift-old")], lines: { create: { id: id("iline-old"), shiftId: id("shift-old"), staffName: "x", description: ymd(inMonth(-2, 10)), hours: 1, rate: bill, amount: bill, taxRatePercent: 10 } }, issues: { create: { id: id("invissue"), issuingCompanyId: c, periodLabel: month(-2), snapshot: isnap } } });
  await inv("draft", month(-1), "DRAFT", { lines: { create: [{ id: id("iline"), shiftId: id("shift-last"), staffName: "x", description: ymd(inMonth(-1, 10)), hours: 1, rate: bill, amount: bill, taxRatePercent: 10 }, { id: id("iline-custom"), staffName: "", description: s("手入力の行"), hours: 1, rate: 500, amount: 500, taxRatePercent: 10 }] } });
  await prisma.invoiceIssue.create({ data: { id: id("invissue-new"), invoiceId: id("inv-issued"), issuingCompanyId: c, periodLabel: month(-2), snapshot: isnap, issuedAt: day(1) } });
  await inv("revising", month(-3), "DRAFT", { issues: { create: { id: id("invissue2"), issuingCompanyId: c, periodLabel: month(-3), snapshot: isnap } } });
  await prisma.companyBankAccount.create({ data: { id: id("bank"), companyId: c, bankName: s("口座"), accountNumber: "7654321", accountHolderName: s("口座") } });
  await prisma.teeLedgerEntry.create({ data: { id: id("tee"), companyId: c, type: "ADJUSTMENT", amount: 100, balanceAfter: 100 } });

  // メモ・お知らせ・やること・経費・交換品・募集
  await prisma.staffNote.create({ data: { id: id("snote"), membershipId: `${c}-m-${staff}`, title: s("社内メモ"), content: s("社内メモ"), authorUserId: `${w}-admin`, attachments: { create: { id: id("att-staff"), url: "/api/files/none", fileName: s("添付"), contentType: "image/png", size: 1 } } } });
  for (const [k, visible] of [["rnote", false], ["rnote-shared", true]])
    await prisma.relationshipNote.create({ data: { id: id(k), companyRelationshipId: rel, companyId: c, title: s(visible ? "スタッフに共有" : "社内メモ"), content: s(visible ? "スタッフに共有" : "社内メモ"), visibleToStaff: visible, authorUserId: `${w}-admin`, attachments: { create: { id: id(`att-${k}`), url: "/api/files/none", fileName: s("添付"), contentType: "image/png", size: 1 } } } });
  await prisma.managerNote.create({ data: { id: id("mnote"), companyId: c, title: s("管理メモ"), content: s("管理メモ"), authorUserId: `${w}-admin`, attachments: { create: { id: id("att-manager"), url: "/api/files/none", fileName: s("添付"), contentType: "image/png", size: 1 } } } });
  await prisma.companyAnnouncement.create({ data: { id: id("ann"), companyId: c, audience: "INDIVIDUAL", staffUserIds: [staff], title: s("お知らせ"), body: s("お知らせ"), attachments: { create: { id: id("att-ann"), url: "/api/files/none", fileName: s("添付"), contentType: "image/png", size: 1 } } } });
  await prisma.staffNotice.create({ data: { id: id("notice"), companyId: c, staffUserId: staff, message: s("お知らせ"), companyAnnouncementId: id("ann") } });
  await prisma.todoItem.create({ data: { id: id("todo"), companyId: c, kind: "MANUAL", title: s("やること"), dueDate: day(3), createdByUserId: `${w}-admin`, comments: { create: { id: id("todoc"), authorUserId: `${w}-admin`, body: s("やること") } } } });
  await prisma.todoItem.create({ data: { id: id("todo-done"), companyId: c, kind: "MANUAL", title: s("やること"), status: "RESOLVED", resolvedAt: new Date(), createdByUserId: `${w}-admin` } });
  await prisma.teamExpense.create({ data: { id: id("expense"), companyId: c, teamId: team, date: inMonth(0, 1), name: s("経費"), amount: 1234, memo: s("経費"), attachments: { create: { id: id("att-expense"), url: "/api/files/none", fileName: s("添付"), contentType: "image/png", size: 1 } } } });
  await prisma.expensePreset.create({ data: { id: id("preset"), companyId: c, name: s("経費"), amount: 10 } });
  await prisma.profitDeduction.create({ data: { id: id("deduct"), companyId: c, name: s("控除"), rateBp: 1000 } });
  await prisma.promoItem.create({ data: { id: id("promo"), companyId: c, imageUrl: "https://example.com/x.png", name: s("交換品"), pointsCost: 1, stock: 5, visibility: "OWN_STAFF", sortOrder: 0 } });
  await prisma.promoItem.create({ data: { id: id("promo2"), companyId: c, imageUrl: "https://example.com/x.png", name: s("交換品"), pointsCost: 1, stock: 5, visibility: "OWN_STAFF", sortOrder: 1 } });
  await prisma.promoRedemption.create({ data: { id: id("redeem"), promoItemId: id("promo"), staffUserId: staff, pointsSpent: 1, shippingAddress: s("発送先") } });
  await prisma.staffPointsLedgerEntry.create({ data: { id: id("points"), staffUserId: staff, type: "ADJUSTMENT", points: 50, balanceAfter: 50 } });
  const recruit = (k, extra) => prisma.publicRecruitment.create({ data: { id: id(k), companyId: c, teamId: team, companyRelationshipId: rel, title: s("募集"), date: day(9), startTime: "09:00", endTime: "18:00", maxEntries: 3, lockedTee: 0, publishedAt: new Date(), ...extra } });
  await recruit("recruit", {});
  await prisma.recruitmentEntry.create({ data: { id: id("entry"), publicRecruitmentId: id("recruit"), staffUserId: staff } });
  await recruit("recruit-stop", { status: "STOPPED", date: day(10) });
  await recruit("recruit-free", { date: day(11) });
  await prisma.recruitmentAnnouncement.create({ data: { id: id("rann"), publicRecruitmentId: id("recruit"), body: s("募集のお知らせ") } });
  // アップロードしただけで、まだ何にも付けていないファイル（会社の管理者・スタッフ本人）
  for (const [k, by] of [["up-admin", `${w}-admin`], ["up-staff", staff]])
    await prisma.privateFile.create({ data: { id: id(k), companyId: c, uploadedByUserId: by, blobUrl: "https://example.com/x", encryptionKey: "x", contentType: "image/png" } });
  await prisma.privateFile.create({ data: { id: id("file"), companyId: c, uploadedByUserId: `${w}-admin`, subjectUserId: staff, attachedAt: new Date(), blobUrl: "https://example.com/x", encryptionKey: "x", contentType: "image/png" } });
  await prisma.privateFile.create({ data: { id: id("file-todo"), companyId: c, uploadedByUserId: `${w}-admin`, attachedAt: new Date(), blobUrl: "https://example.com/x", encryptionKey: "x", contentType: "image/png" } });
}

// 業務委託のスタッフ（支払明細を送って、本人が請求書を出す人）
export async function seedContractor(w) {
  const c = `${w}-co`;
  const u = `${w}-con`;
  const wage = wageOf(w);
  const from = new Date("2025-01-01");
  await user(u, secret(w, "業務委託のスタッフ"));
  await member(c, u, "STAFF", { hireDate: from });
  await prisma.teamMembership.create({ data: { id: `${w}-tm-con`, teamId: `${w}-team1`, userId: u, role: "TEAM_MEMBER" } });
  await prisma.contractTemplate.create({ data: { id: `${w}-con-tpl`, companyId: c, title: secret(w, "業務委託契約"), employmentType: "CONTRACTOR", jobDescription: "x", wageType: "DAILY", wageAmount: wage, contractStartDate: from, status: "LOCKED" } });
  await prisma.staffContract.create({ data: { id: `${w}-con-contract`, templateId: `${w}-con-tpl`, staffUserId: u, wageAmountSnapshot: wage, contractStartDate: from, consentedAt: from, status: "ACTIVE", wageVersions: { create: { id: `${w}-con-cwage`, wageAmount: wage, effectiveFrom: from } } } });
  for (const [k, date] of [["1", inMonth(-1, 5)], ["2", inMonth(-1, 20)], ["3", inMonth(-2, 5)], ["4", inMonth(-2, 20)], ["5", inMonth(-4, 5)], ["6", inMonth(-5, 5)]]) {
    await prisma.shift.create({ data: { id: `${w}-con-shift${k}`, companyId: c, teamId: `${w}-team1`, staffUserId: u, source: "INHOUSE", taskName: `${w}作業`, date, startTime: "09:00", endTime: "18:00", createdVia: "ASSIGN" } });
    await prisma.workReport.create({ data: { id: `${w}-con-rep${k}`, shiftId: `${w}-con-shift${k}`, staffUserId: u, outcome: "WORKED", clockIn: date, clockOut: new Date(date.getTime() + 9 * 3600e3), breakMinutes: 60, computedMinutes: 480, submittedAt: date, approvalStatus: "APPROVED", approvedAt: date } });
  }
  const line = (k, shift, date) => ({ create: { id: `${w}-con-line${k}`, shiftId: `${w}-con-shift${shift}`, kind: "SHIFT", description: ymd(date), hours: 8, rate: wage, amount: wage } });
  await prisma.salarySlip.create({ data: { id: `${w}-con-slip-draft`, companyId: c, staffUserId: u, targetMonth: month(-1), lines: line(1, 1, inMonth(-1, 5)) } });
  await prisma.salarySlip.create({ data: { id: `${w}-con-slip-first`, companyId: c, staffUserId: u, targetMonth: month(-2), status: "INVOICED", periodEnd: ymd(inMonth(-2, 10)), lines: line(3, 3, inMonth(-2, 5)) } });
  await prisma.salarySlip.create({ data: { id: `${w}-con-slip-asked`, companyId: c, staffUserId: u, targetMonth: month(-4), status: "REQUESTED", lines: line(5, 5, inMonth(-4, 5)) } });
  // スタッフが発行した後に、会社が直している途中の請求書（発行した時は今の単価より1円安い）
  const old = { kind: "SHIFT", shiftId: `${w}-con-shift6`, description: `${ymd(inMonth(-5, 5))} 勤務`, hours: 1, rate: wage - 1, amount: wage - 1 };
  await prisma.salarySlip.create({ data: { id: `${w}-con-slip-revising`, companyId: c, staffUserId: u, targetMonth: month(-5), lines: { create: old } } });
  await prisma.staffInvoice.create({ data: { id: `${w}-con-sinv-revising`, companyId: c, staffUserId: u, targetMonth: month(-5), status: "DRAFT", submittedAt: inMonth(-5, 11), chargeSettledAt: inMonth(-5, 11), sourceSalarySlipId: `${w}-con-slip-revising`, total: wage - 1,
    lastIssued: {
      invoice: { workLines: [old], expenses: [], note: secret(w, "前に発行した請求書のメモ"), issuerName: "名前", issuerAddress: "住所", withholding: false, taxExclusive: false, showWorkplace: true, workSubtotal: wage - 1, taxAmount: 0, withholdingAmount: 0, expensesTotal: 0, total: wage - 1, submittedAt: inMonth(-5, 11).toISOString(), reviewedAt: inMonth(-5, 11).toISOString() },
      slip: { deductions: [], removedDeductions: [], paidLeaveDaysUsed: 0, paidLeaveDailyRate: 0, paymentDay: null, note: null, periodEnd: null, groupShiftLines: true, showWorkplace: true, lineOrder: [], excludedShiftIds: [], includedShiftIds: [], excludedLineKeys: [] },
      lines: [{ ...old, sortOrder: 0, isManuallyEdited: false, autoKey: null }],
    } } });
  await prisma.staffInvoice.create({ data: { id: `${w}-con-sinv-issued`, companyId: c, staffUserId: u, targetMonth: month(-2), status: "APPROVED", submittedAt: inMonth(-2, 11), chargeSettledAt: inMonth(-2, 11), sourceSalarySlipId: `${w}-con-slip-first`, total: wage, note: secret(w, "発行した請求書のメモ") } });
  await prisma.staffInvoice.create({ data: { id: `${w}-con-sinv`, companyId: c, staffUserId: u, targetMonth: month(-4), status: "REQUESTED", requestedAt: new Date(), sourceSalarySlipId: `${w}-con-slip-asked`, total: wage, note: secret(w, "請求書のメモ") } });
}

// TeeRAを使っている依頼主C（A社の実在の取引先）と、A社・B社を掛け持ちするスタッフ
export async function seedShared() {
  await prisma.company.create({ data: { id: "C-co", name: "依頼主C", planTier: "PRO" } });
  await user("C-admin", "依頼主Cの管理者");
  await member("C-co", "C-admin", "COMPANY_ADMIN");
  await prisma.companyRelationship.create({ data: { id: "A-rel-client", ownerCompanyId: "A-co", agencyCompanyId: "A-co", clientCompanyId: "C-co", clientAddress: secret("A", "依頼主の住所") } });
  await user("S-dual", "掛け持ちさん");
  for (const w of ["A", "B"]) {
    await member(`${w}-co`, "S-dual", "STAFF", { address: secret(w, "住所"), bankName: secret(w, "口座"), accountNumber: "1", accountHolderName: "x" });
    await prisma.teamMembership.create({ data: { id: `${w}-tm-dual`, teamId: `${w}-team1`, userId: "S-dual", role: "TEAM_MEMBER" } });
  }
  await prisma.contractTemplate.create({ data: { id: "A-tpl-upload", companyId: "A-co", title: secret("A", "書面の契約"), employmentType: "PART_TIME", jobDescription: "x", wageType: "DAILY", wageAmount: wageOf("A"), contractStartDate: new Date("2025-01-01"), isUploadOnly: true } });
  await prisma.stripeSubscription.create({ data: { id: "A-sub", companyId: "A-co", stripeSubscriptionId: "sub_guard", planTier: "PRO", status: "ACTIVE" } });
}
