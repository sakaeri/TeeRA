import ts from "typescript";
import path from "node:path";
import { readdirSync, readFileSync } from "node:fs";
import { day, inMonth, month, ymd } from "./_world.mjs";

// "use server" のファイルを全部読み、操作の一覧と、引数の型から作った引数を返す。
// 操作が増えても自動で確認の対象に入る（引数の名前がIDなのに、何のIDか分からない時はエラーにして、下の表に足してもらう）

export function findActionFiles(dir) {
  return readdirSync(dir, { recursive: true })
    .filter((f) => /\.tsx?$/.test(f))
    .map((f) => path.join(dir, f))
    .filter((f) => /^"use server"/m.test(readFileSync(f, "utf8")))
    .sort();
}

// 引数の名前 → どの行のIDを渡すか（複数あれば順に試す）。wは会社の印
const IDS = {
  shiftId: ["shift-pending", "shift-future", "shift-unreported", "shift-cancelled", "shift-last", "shift-today", "shift-rejected"],
  shiftIds: ["shift-missed", "shift-future", "shift-last"],
  workReportId: ["rep-pending", "rep-last", "rep-confirm", "rep-rejected"],
  staffUserId: ["staff1"], userId: ["staff1"], targetUserId: ["staff1", "editor"], recipientUserId: ["staff1"], proxyUserId: ["proxy"],
  membershipId: ["co-m-A"],
  teamId: ["team1"], teamIds: ["team1"], companyId: ["co"],
  companyRelationshipId: ["rel-proxy", "rel-empty"], viaAgencyRelationshipId: ["rel-agency"], relationshipId: ["rel-proxy"],
  contractTemplateId: ["tpl"], templateId: ["tpl", "tpl-locked"], staffContractId: ["contract"], endingContractId: ["contract"],
  placementRateId: ["prate", "prate-unused"], staffTaskRateId: ["srate"], versionId: ["sratev2"], allowanceId: ["allow", "item"],
  salarySlipId: ["slip-draft", "slip-issued", "slip-revising"], recruitmentId: ["recruit", "recruit-free", "recruit-stop"], recruitmentIds: ["recruit", "recruit-free"],
  announcementId: ["ann"], requestId: ["req", "req-off"], todoItemId: ["todo"], commentId: ["todoc"], redemptionId: ["redeem"], promoItemId: ["promo"],
  overrideShiftIds: ["shift-future"], noticeId: ["notice"], accountId: ["bank"], keepAttachmentIds: ["att-expense"], staffUserIds: ["staff1"], workReportIds: ["rep-pending"],
  uncheckedShiftIds: ["shift-last"], deductionId: null, id: null, sourceSalarySlipId: ["slip-issued"],
};
// 同じ名前でも、操作によって指すものが違うもの（「操作.引数」または「フォルダ.引数」）
const IDS_BY_ACTION = {
  "invoices.invoiceId": ["inv-draft", "inv-issued", "inv-revising"],
  "invoices.lineId": ["iline-custom", "iline"], "payroll.lineId": ["sline-custom", "sline"],
  "payroll.invoiceId": ["sinv-submitted", "sinv-approved", "sinv-unopened"], "staff.invoiceId": ["sinv-requested", "sinv-submitted"],
  "hideInvoiceIssueAction.issueId": ["invissue"], "hideSalarySlipIssueAction.issueId": ["slipissue"],
  "hideInvoiceIssueAction.invoiceId": ["inv-issued"], "hideSalarySlipIssueAction.salarySlipId": ["slip-issued"],
  "cancelInvoiceRevisionAction.invoiceId": ["inv-revising"], "cancelSalarySlipRevisionAction.salarySlipId": ["slip-revising"],
  "resolveTodoAction.id": ["todo"], "reopenTodoAction.id": ["todo-done"],
  "updateTeamExpenseAction.id": ["expense"], "deleteTeamExpenseAction.id": ["expense"], "deleteExpensePresetAction.id": ["preset"], "deleteProfitDeductionAction.id": ["deduct"],
  "updatePromoItemAction.id": ["promo"], "deletePromoItemAction.id": ["promo2"], "movePromoItemAction.id": ["promo"],
  "deleteStaffNoteAction.noteId": ["snote"], "setStaffNoteTitleAction.noteId": ["snote"], "deleteRelationshipNoteAction.noteId": ["rnote"], "setRelationshipNoteTitleAction.noteId": ["rnote"],
  "deleteManagerNoteAction.noteId": ["mnote"], "setManagerNoteTitleAction.noteIds": ["mnote"],
  "deleteRecruitmentAnnouncementAction.announcementId": ["rann"], "consentContractAction.staffContractId": ["contract"],
  "deleteStaffTaskRateVersionAction.versionId": ["sratev2"], "deletePlacementTaskNameAction.placementRateId": ["prate-unused"],
  "deleteTemplateAction.templateId": ["tpl"], "listFutureShiftsAction.companyRelationshipId": ["rel-proxy"],
  "deleteCompanyRelationshipAction.companyRelationshipId": ["rel-empty", "rel-proxy"], "deleteStaffAction.staffUserId": ["proxy", "staff1"],
  "assignExistingTemplateAction.staffUserId": ["staff2"], "assignUploadOnlyTemplateAction.staffUserId": ["staff2"],
};

// 型だけでは正しい値が分からない操作の引数の直し方。id("種類") は、その回に使う会社の行のID
const TWEAKS = {
  createManualTodoAction: ([i], id) => [{ ...i, recipientUserId: id("admin"), imageUrl: `/api/files/${id("up-admin")}` }],
  setStaffTeamsAction: ([s], id) => [s, [id("team2")]],
  setClientTeamsAction: ([r], id) => [r, [id("team2")]],
  updateCompanyHourlyRoundingAction: () => [15, "UP"],
  updateCompanySealAction: () => ["data:image/png;base64,iVBORw0KGgo="],
  updateCompanySealOpacityAction: (_, id, round) => [round % 2 ? 30 : 70],
  updateStaffIdDocumentAction: ([m, side], id) => [m, side, `/api/files/${id("up-admin")}`],
  updateMyIdDocumentAction: ([c, side], id) => [c, side, `/api/files/${id("up-staff")}`],
  setStaffAllowedRequestDesireAction: ([m]) => [m, "OFF"],
  createAssignedShiftAction: ([i], id, round) => [{ ...i, dates: [ymd(day(16))], overridesByDate: undefined, confirmedOffDates: [], viaAgencyRelationshipId: round % 2 ? undefined : i.viaAgencyRelationshipId, companyRelationshipId: round % 2 ? i.companyRelationshipId : undefined, taskName: undefined, allowances: [] }],
  dismissShiftRequestAction: ([r]) => [r, ymd(day(12))],
  cancelOwnShiftRequestDateAction: ([r]) => [r, ymd(day(12))],
  setTaskCancelRulesAction: ([i], id) => [{ ...i, taskNames: [`${id("x")[0]}作業`] }],
  deleteStaffTaskRateAction: (_, id) => [id("srate-unused")],
  generateStaffContractFromUploadAction: ([i, s], id) => [i, s, `/api/files/${id("up-admin")}`, undefined],
  assignUploadOnlyTemplateAction: ([, s], id) => [id("tpl-upload"), s, `/api/files/${id("up-admin")}`, undefined],
  movePlacementRateStartAction: ([r]) => [r, "2024-06-01"],
  moveStaffTaskRateStartAction: ([r]) => [r, "2024-06-01"],
  moveContractStartEarlierAction: ([r]) => [r, "2024-06-01"],
  moveContractEndLaterAction: (_, id) => [id("contract-ended"), "2025-03-31"],
  alignStaffRateNameAction: ([r], id) => [r, `${id("x")[0]}未使用`],
  setStaffFinanceTeamAction: ([s, m], id) => [s, m, id("team2")],
  unmarkShiftBilledAction: ([i], id) => [i, id("shift-billed")],
  restoreExcludedShiftAction: ([i], id) => [i, id("shift-last2")],
  restoreExcludedSalaryShiftAction: ([i], id) => [i, id("shift-last2")],
  dismissMissedEarlierShiftAction: ([i], id) => [i, id("shift-missed")],
  setSalarySlipPeriodEndAction: (_, id) => [id("con-slip-draft"), ymd(inMonth(-1, 10))],
  createNextSalarySlipAction: (_, id) => [id("con-slip-first")],
  requestSalarySlipToStaffAction: (_, id) => [id("con-slip-draft")],
  cancelSalarySlipRequestAction: (_, id) => [id("con-slip-asked")],
  applySlipRecalcAction: (_, id) => [id("con-slip-revising"), [id("con-shift6")]],
  reopenIssuedStaffInvoiceAction: (_, id) => [id("con-slip-first")],
  updateDeductionsAction: ([s]) => [s, [{ id: "d9", label: "確認", amount: 5 }]],
  removeDeductionAction: ([s]) => [s, "d1"],
  excludeAutoDeductionAction: ([s]) => [s, "d1"],
  restoreRemovedDeductionAction: ([s]) => [s, "d2"],
  restoreExcludedLineKeyAction: ([s]) => [s, "deduction:auto-x|x"],
  reviewStaffInvoiceAction: ([, d, r], id) => [id("sinv-submitted"), d, r],
  issuedDocumentsForReportAction: (_, id) => [id("rep-old")],
  undoQrPunchAction: (_, id) => [id("shift-working"), "clocked_in"],
  clockOutAction: (_, id) => [id("shift-working")],
  saveWorkReportDraftAction: (_, id) => [{ shiftId: id("shift-working"), breakMinutes: 0, comment: "確認" }],
  clockOutAndSubmitAction: (_, id) => [{ shiftId: id("shift-working"), breakMinutes: 0 }],
  consentContractAction: ([, c, p], id) => [id("contract-pending1"), c, p],
};

const HM = /(startTime|clockIn$|clockInTime)/;
function text(name, action) {
  if (/Time$|^clock(In|Out)$/.test(name)) return HM.test(name) ? "09:30" : "18:30";
  if (/targetMonth|periodLabel|fromMonth/.test(name)) return month(0);
  if (name === "date" && /Past|Unscheduled/.test(action)) return ymd(day(-8));
  if (/date|day$|From$|Start$|End$|At$|newFrom|newStart|newEnd|periodEnd|^dates$/i.test(name)) return ymd(day(8));
  if (/email/i.test(name)) return "guard-new@guard.example";
  if (/url/i.test(name)) return "/api/files/none";
  if (/registrationNumber|^number$/i.test(name)) return "T1234567890123";
  if (/hone/.test(name)) return "0312345678";
  if (/accountNumber/.test(name)) return "1234567";
  return "確認";
}

export function loadActions(root) {
  const files = findActionFiles(path.join(root, "src/app"));
  const config = ts.parseJsonConfigFileContent(ts.readConfigFile(path.join(root, "tsconfig.json"), ts.sys.readFile).config, ts.sys, root);
  const program = ts.createProgram(files, { ...config.options, incremental: false, noEmit: true });
  const checker = program.getTypeChecker();
  const out = [];
  for (const file of files) {
    const source = program.getSourceFile(file);
    const area = path.relative(path.join(root, "src/app"), file).split(path.sep).slice(0, -1).at(-1);
    for (const symbol of checker.getExportsOfModule(checker.getSymbolAtLocation(source))) {
      const signature = checker.getTypeOfSymbolAtLocation(symbol, source).getCallSignatures()[0];
      if (!signature) continue;
      const params = signature.getParameters().map((p) => ({ name: p.name, type: checker.getTypeOfSymbolAtLocation(p, source) }));
      out.push({ name: symbol.name, area, file, params, usesForm: params.some((p) => checker.typeToString(p.type) === "FormData") });
    }
  }

  // worldOf(i)：i番目のIDを、どの会社のものにするか。roundごとに、選べる値を順に替える
  function build(action, round, worldOf) {
    let ids = 0;
    const missing = [];
    const idFor = (name) => {
      const list = IDS_BY_ACTION[`${action.name}.${name}`] ?? IDS_BY_ACTION[`${action.area}.${name}`] ?? IDS[name];
      if (list === undefined) missing.push(name);
      if (!list) return "none";
      const w = worldOf(ids++);
      const key = list[round % list.length];
      return key === "co-m-A" ? `${w}-co-m-${w}-staff1` : `${w}-${key}`;
    };
    const value = (type, name, depth = 0) => {
      if (type.symbol?.name === "Date") return day(8);
      const isId = /Ids?$|^ids?$/.test(name) && name !== "paid";
      if (type.isUnion()) {
        const parts = type.types.filter((t) => !(t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)));
        const literals = parts.filter((t) => t.isStringLiteral() || t.isNumberLiteral());
        if (literals.length) return literals[round % literals.length].value;
        if (parts.every((t) => t.flags & ts.TypeFlags.BooleanLike)) return !(name.startsWith("isUndecided") || name.startsWith("isAllDay")) && round % 2 === 0;
        return value(parts[0], name, depth);
      }
      if (type.isStringLiteral() || type.isNumberLiteral()) return type.value;
      if (type.flags & ts.TypeFlags.StringLike) return isId ? idFor(name) : name === "taskName" || name === "from" ? `${worldOf(-1)}作業` : text(name, action.name);
      if (type.flags & ts.TypeFlags.NumberLike) return /year/i.test(name) ? Number(month(0).slice(0, 4)) : /month$/i.test(name) ? Number(month(0).slice(5)) : /percent/i.test(name) ? 10 : /delta|sequence|days/.test(name) ? 1 : /hour$|day$/i.test(name) ? 15 : 60;
      if (type.flags & ts.TypeFlags.BooleanLike) return round % 2 === 0;
      if (checker.isArrayType(type)) return [value(checker.getTypeArguments(type)[0], name, depth + 1)];
      if (type.flags & ts.TypeFlags.Object || type.isIntersection()) {
        if (depth > 4) return undefined;
        const o = {};
        for (const p of checker.getPropertiesOfType(type)) {
          // 添付は、空で送る（中身のアップロードはこの確認の対象外）
          if (p.name === "attachments") o[p.name] = [];
          else o[p.name] = value(checker.getTypeOfSymbol(p), p.name, depth + 1);
        }
        return o;
      }
      return undefined;
    };
    let args = action.params.map((p) => (p.name === "attachments" ? [] : value(p.type, p.name)));
    const w = worldOf(0);
    if (TWEAKS[action.name]) args = TWEAKS[action.name](args, (k) => `${w}-${k}`, round);
    return { args, ids, missing };
  }
  return { actions: out, build };
}
