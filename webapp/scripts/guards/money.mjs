import "./_env.mjs";
import path from "node:path";
import { wipe, sql } from "./_db.mjs";
import { seedCompany, seedContractor, day, inMonth, month, ymd, wageOf, billOf } from "./_world.mjs";
import { prisma } from "@/lib/prisma";
import { collect } from "./_collect.mjs";

// 請求書・給料明細・業務委託の請求書を、人が思いつかない順番で操作し続けて、1手ごとに
// 「同じ勤務を2回請求していないか」「2回払っていないか」「Teeの残高が合うか」を、最後に
// 「どこにも出てこない（請求・支払いの漏れに気づけない）勤務が無いか」を見る。
// 順番は種（seed）で決まるので、失敗したら同じ種でもう一度同じことが起きる：money.mjs --seed 12

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : fallback;
};
const only = arg("seed", 0);
const FROM = only || arg("from", 1);
const RUNS = only ? 1 : arg("runs", 14);
const STEPS = arg("steps", 70);
const root = process.cwd();
const mod = (p) => import(path.join(root, "src/app", p));
const [inv, pay, staffActions, reports, calendar, cancellations, invPage, payPage] = await Promise.all([
  mod("company/invoices/actions.ts"), mod("company/payroll/actions.ts"), mod("staff/actions.ts"), mod("company/workreports/actions.ts"),
  mod("company/calendar/actions.ts"), mod("company/cancellations/actions.ts"), mod("company/invoices/page.tsx"), mod("company/payroll/page.tsx"),
]);
const ADMIN = { userId: "A-admin", companyId: "A-co" };
const CON = { userId: "A-con", companyId: "A-co" };
const RELS = ["A-rel-proxy", "A-rel-empty"];
const STAFF = ["A-staff1", "A-con", "A-conproxy"];
const MONTHS = [0, -1, -2];

async function seed() {
  await wipe();
  await seedCompany("A");
  await seedContractor("A");
  await prisma.staffInvoice.deleteMany();
  await prisma.salarySlip.deleteMany();
  await prisma.shift.deleteMany();
  // 無料プラン：無料枠を使い切ると、Teeが減る
  await prisma.company.update({ where: { id: "A-co" }, data: { planTier: "FREE", teeBalance: 25 } });
  const from = new Date("2025-01-01");
  const base = { companyId: "A-co", jobDescription: "x", wageType: "DAILY", wageAmount: wageOf("A"), contractStartDate: from, status: "LOCKED" };
  await prisma.contractTemplate.create({ data: { id: "A-tpl", title: "雇用", employmentType: "PART_TIME", ...base } });
  await prisma.user.create({ data: { id: "A-conproxy", email: "a-conproxy@guard.example", name: "業務委託の仮スタッフ", isProxy: true } });
  await prisma.companyMembership.create({ data: { id: "A-co-m-A-conproxy", companyId: "A-co", userId: "A-conproxy", role: "STAFF" } });
  for (const [staff, templateId] of [["A-staff1", "A-tpl"], ["A-conproxy", "A-con-tpl"]])
    await prisma.staffContract.create({ data: { id: `${staff}-contract`, templateId, staffUserId: staff, wageAmountSnapshot: wageOf("A"), contractStartDate: from, consentedAt: from, status: "ACTIVE", wageVersions: { create: { wageAmount: wageOf("A"), effectiveFrom: from } } } });
  await prisma.companyMembership.update({ where: { id: "A-co-m-A-con" }, data: { address: "住所" } });
  for (const rel of RELS) {
    await prisma.companyPlacementRate.create({ data: { companyId: "A-co", companyRelationshipId: rel, taskName: "作業", versions: { create: { wageType: "DAILY", amount: billOf("A"), effectiveFrom: from } } } });
    await prisma.clientCancelRule.create({ data: { companyId: "A-co", companyRelationshipId: rel, cancelPolicy: "FEE_AFTER_DEADLINE", cancelDeadlineDaysBefore: 30, cancelDeadlineTime: "12:00", cancelFeeAmount: 5000 } });
    for (const staff of STAFF)
      await prisma.staffTaskRate.create({ data: { companyId: "A-co", staffUserId: staff, companyRelationshipId: rel, taskName: "作業", versions: { create: { wageType: "DAILY", amount: wageOf("A"), effectiveFrom: from } } } });
  }
  // まだ報告の無いシフト（取り消したり、別の枠に変えたりする）
  for (const [si, staff] of STAFF.entries())
    for (const m of MONTHS)
      for (const [i, d] of [5, 17].entries())
        await prisma.shift.create({ data: { id: `N${si}${-m}${d}`, companyId: "A-co", teamId: "A-team1", staffUserId: staff, source: "CLIENT", companyRelationshipId: RELS[i], taskName: "作業", date: inMonth(m, d), startTime: "09:00", endTime: "18:00", createdVia: "ASSIGN", createdByCompanyId: "A-co" } });
  for (const [si, staff] of STAFF.entries())
    for (const [i, n] of [2, 3, 5, 8].entries())
      await prisma.shift.create({ data: { id: `F${si}${n}`, companyId: "A-co", teamId: "A-team1", staffUserId: staff, source: "CLIENT", companyRelationshipId: RELS[i % 2], taskName: "作業", date: day(n), startTime: "09:00", endTime: "18:00", createdVia: "ASSIGN", createdByCompanyId: "A-co" } });
  // 1人×1か月に5日。取引先・社内を混ぜ、承認前のものも残す
  for (const [si, staff] of STAFF.entries())
    for (const m of MONTHS)
      for (const [i, d] of [3, 9, 15, 21, 27].entries()) {
        const id = `S${si}${-m}${d}`;
        const rel = [RELS[0], RELS[0], RELS[1], RELS[0], null][(i + si) % 5];
        const date = inMonth(m, d);
        await prisma.shift.create({ data: { id, companyId: "A-co", teamId: "A-team1", staffUserId: staff, source: rel ? "CLIENT" : "INHOUSE", companyRelationshipId: rel, taskName: "作業", date, startTime: "09:00", endTime: "18:00", createdVia: "ASSIGN", createdByCompanyId: "A-co" } });
        await prisma.workReport.create({ data: { id: `R${id}`, shiftId: id, staffUserId: staff, outcome: "WORKED", clockIn: date, clockOut: new Date(date.getTime() + 9 * 3600e3), breakMinutes: 60, computedMinutes: 480, taskName: "作業", submittedAt: date, ...((i * 7 + si + -m) % 3 ? { approvalStatus: "APPROVED", approvedAt: date } : {}) } });
      }
}

// いつも同じ順番になる乱数
function random(seedNumber) {
  let x = seedNumber * 2654435761;
  return () => {
    x = (x + 0x6d2b79f5) | 0;
    let t = Math.imul(x ^ (x >>> 15), 1 | x);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const open = async (page, sp) => {
  globalThis.__viewer = ADMIN;
  const out = [];
  await collect(await page.default({ searchParams: Promise.resolve(sp) }), out, new Set(), "");
  return out.map(([t]) => t);
};
const invoicing = await import(path.join(root, "src/lib/domain/invoicing.ts"));
const payroll = await import(path.join(root, "src/lib/domain/payroll.ts"));

// 二重や抜けは「直しかけの書類がある間に、ほかの月の書類を触る」ような時に起きるので、そういう操作を多めに選ぶ
const OFTEN = { "修正する": 5, "修正をやめる": 4, "今の計算に直す": 4, "前の月の分を入れる": 5, "発行": 5, "確認の依頼を取り消す": 3, "次の分を作る": 3, "スタッフに確認を依頼": 4, "スタッフが発行": 3, "スタッフが発行した請求書を直す": 4, "全部承認": 2, "請求書を出す": 4, "承認する": 3 };

async function step(pick, chance, focus) {
  const m = month(pick(chance(0.9) ? focus.months : MONTHS));
  const kind = pick(focus.kinds);
  if (kind === "invoice") {
    const rel = chance(0.95) ? focus.rel : pick(RELS);
    // 3回に1回は、前から開いたままの画面で操作する（開き直すと作り直される行が、古いまま残っている）
    const find = () => prisma.invoice.findFirst({ where: { companyRelationshipId: rel, periodLabel: m }, include: { lines: true } });
    let doc = chance(0.33) ? await find() : null;
    if (!doc) {
      await open(invPage, { month: m, client: rel });
      doc = await find();
    }
    globalThis.__viewer = ADMIN;
    if (!doc) return ["請求書を開く", m, rel];
    const line = doc.lines.length ? pick(doc.lines) : null;
    const earlier = (await invoicing.unbilledEarlierShifts(doc.id)).map((s) => s.shiftId);
    const excluded = Array.isArray(doc.excludedShiftIds) && doc.excludedShiftIds.length ? pick(doc.excludedShiftIds) : null;
    const ops = doc.status === "ISSUED"
      ? { "修正する": () => inv.reopenInvoiceForEditAction(doc.id), "もう一度発行": () => inv.issueInvoiceAction(doc.id), "見るだけ": () => null }
      : {
          "発行": async () => { await inv.setDueDateAction(doc.id, ymd(inMonth(1, 20))); return inv.issueInvoiceAction(doc.id); },
          "発行（2回同時に押す）": async () => { await inv.setDueDateAction(doc.id, ymd(inMonth(1, 20))); return Promise.all([inv.issueInvoiceAction(doc.id), inv.issueInvoiceAction(doc.id)]); },
          "下書きを消す": () => inv.deleteDraftInvoiceAction(doc.id),
          ...((await prisma.invoiceIssue.count({ where: { invoiceId: doc.id } })) ? { "修正をやめる": () => inv.cancelInvoiceRevisionAction(doc.id) } : {}),
          ...(line ? { "行を消す": () => inv.deleteLineAction(line.id), "行を直す": () => inv.updateLineAction(line.id, 1, 9999, 10) } : {}),
          ...(earlier.length ? { "前の月の分を入れる": () => inv.includeEarlierShiftsAction(doc.id, chance(0.5) ? earlier : [pick(earlier)]), "前の月の分を請求済みに": () => inv.markEarlierShiftsBilledAction(doc.id, [pick(earlier)]) } : {}),
          ...(excluded ? { "外した勤務を戻す": () => inv.restoreExcludedShiftAction(doc.id, excluded) } : {}),
        };
    return run(`請求書 ${m} ${rel}`, ops, pick);
  }
  if (kind === "slip") {
    const staff = chance(0.95) ? focus.staff : pick(STAFF);
    const seqs = await prisma.salarySlip.findMany({ where: { staffUserId: staff, targetMonth: m }, select: { sequence: true } });
    const seq = seqs.length ? pick(seqs).sequence : 1;
    const find = () => prisma.salarySlip.findFirst({ where: { staffUserId: staff, targetMonth: m, sequence: seq }, include: { lines: true } });
    let doc = chance(0.33) ? await find() : null;
    if (!doc) {
      await open(payPage, { month: m, staff, seq: String(seq) });
      doc = await find();
    }
    globalThis.__viewer = ADMIN;
    if (!doc) return ["明細を開く", m, staff];
    const line = doc.lines.length ? pick(doc.lines) : null;
    const earlier = (await payroll.listMissedEarlierShifts(doc)).map((s) => s.shiftId);
    const recalc = (await payroll.listSlipRecalc(doc.id)).map((i) => i.key);
    const excluded = Array.isArray(doc.excludedShiftIds) && doc.excludedShiftIds.length ? pick(doc.excludedShiftIds) : null;
    const ops = doc.status !== "DRAFT"
      ? { "修正する": () => pay.reopenSalarySlipAction(doc.id), "次の分を作る": () => pay.createNextSalarySlipAction(doc.id), "確認の依頼を取り消す": () => pay.cancelSalarySlipRequestAction(doc.id), "もう一度発行": () => pay.issueSalarySlipAction(doc.id), ...(doc.status === "INVOICED" ? { "スタッフが発行した請求書を直す": () => pay.reopenIssuedStaffInvoiceAction(doc.id), "スタッフが発行した請求書を直す（2回同時に押す）": () => Promise.all([pay.reopenIssuedStaffInvoiceAction(doc.id), pay.reopenIssuedStaffInvoiceAction(doc.id)]) } : {}) }
      : {
          "発行": () => pay.issueSalarySlipAction(doc.id),
          "発行（2回同時に押す）": () => Promise.all([pay.issueSalarySlipAction(doc.id), pay.issueSalarySlipAction(doc.id)]),
          "スタッフに確認を依頼": () => pay.requestSalarySlipToStaffAction(doc.id),
          "下書きを消す": () => pay.deleteDraftSalarySlipAction(doc.id),
          ...(recalc.length ? { "今の計算に直す": () => pay.applySlipRecalcAction(doc.id, chance(0.5) ? recalc : [pick(recalc)]) } : {}),
          ...((await prisma.salarySlipIssue.count({ where: { salarySlipId: doc.id } })) || (await prisma.staffInvoice.findUnique({ where: { sourceSalarySlipId: doc.id } }))?.lastIssued ? { "修正をやめる": () => pay.cancelSalarySlipRevisionAction(doc.id) } : {}),
          "◯日まで": () => pay.setSalarySlipPeriodEndAction(doc.id, chance(0.3) ? null : `${m}-${pick(["10", "16", "22"])}`),
          ...(line ? { "行を消す": () => pay.deleteLineAction(line.id), "行を直す": () => pay.updateLineAction(line.id, 1, 9999) } : {}),
          ...(earlier.length ? { "前の月の分を入れる": () => pay.includeMissedEarlierShiftsAction(doc.id, chance(0.5) ? earlier : [pick(earlier)]), "前の月の分を入れない": () => pay.dismissMissedEarlierShiftAction(doc.id, pick(earlier)) } : {}),
          ...(excluded ? { "外した勤務を戻す": () => pay.restoreExcludedSalaryShiftAction(doc.id, excluded) } : {}),
        };
    return run(`明細 ${m} ${staff} ${seq}枚目`, ops, pick);
  }
  if (kind === "report") {
    const all = await prisma.workReport.findMany({ orderBy: { id: "asc" } });
    const waiting = all.filter((x) => x.approvalStatus === "PENDING");
    const r = pick(waiting.length && chance(0.6) ? waiting : all);
    globalThis.__viewer = ADMIN;
    const input = { workReportId: r.id, clockIn: "09:00", clockOut: "17:00", breakMinutes: 60 };
    return run(`報告 ${r.id}`, {
      "承認": () => reports.approveWorkReportAction(r.id),
      "全部承認": async () => reports.approveWorkReportsAction((await prisma.workReport.findMany({ where: { approvalStatus: "PENDING" }, select: { id: true } })).map((x) => x.id)),
      "承認を取り消す": () => reports.revokeWorkReportApprovalAction(r.id),
      "修正": () => reports.correctWorkReportAction(input),
      "当日キャンセルに直す": () => reports.correctWorkReportAction({ ...input, outcome: "CANCELLED_BY_EMPLOYER" }),
      "欠勤に直す": () => reports.correctWorkReportAction({ ...input, outcome: "ABSENT" }),
      "勤務先を変える": () => reports.correctWorkReportAction({ ...input, companyRelationshipId: pick([...RELS, ""]) }),
    }, pick);
  }
  if (kind === "shift") {
    const all = await prisma.shift.findMany({ include: { workReport: true, cancellation: true }, orderBy: [{ date: "asc" }, { id: "asc" }] });
    const cancelled = all.filter((x) => x.cancellation);
    if (cancelled.length && chance(0.4)) {
      const c = pick(cancelled);
      globalThis.__viewer = ADMIN;
      return run(`キャンセル ${c.id}`, {
        "キャンセル料を請求": () => cancellations.billCancellationFeeAction(c.id, 5000),
        "シフトを削除": () => calendar.deleteShiftAction(c.id),
      }, pick);
    }
    const live = all.filter((x) => x.status === "CONFIRMED");
    const coming = live.filter((x) => x.date >= day(1) && !x.workReport);
    const s = pick(coming.length && chance(0.7) ? coming : live);
    globalThis.__viewer = ADMIN;
    return run(`シフト ${s.id}`, {
      "削除": () => calendar.deleteShiftAction(s.id),
      "取り消す": () => calendar.cancelShiftAction(s.id, { reason: "CLIENT", feeAmount: 5000, notifyStaff: false }),
      "別の枠に変える": () => calendar.transferShiftAction(s.id, { reason: "CLIENT", feeAmount: 5000, companyRelationshipId: RELS.find((r) => r !== s.companyRelationshipId), taskName: "作業", startTime: "10:00", endTime: "19:00", isUndecided: false }),
    }, pick);
  }
  // スタッフが自分で出す請求書
  if (kind === "submit") {
    globalThis.__viewer = CON;
    const input = { expenses: [], issuerName: "名前", issuerAddress: "住所", registrationNumber: "", note: "", uncheckedShiftIds: [] };
    return run(`業務委託の請求書 ${m}`, { "請求書を出す": () => staffActions.saveStaffInvoiceAction({ companyId: "A-co", targetMonth: m, sequence: pick([1, 2]), periodEnd: chance(0.3) ? `${m}-16` : null, input, submit: true }) }, pick);
  }
  const sinv = await prisma.staffInvoice.findFirst({ where: { targetMonth: m }, orderBy: { sequence: chance(0.5) ? "asc" : "desc" } });
  if (!sinv) return ["業務委託の請求書は無い", m];
  const as = (viewer, fn) => () => {
    globalThis.__viewer = viewer;
    return fn();
  };
  return run(`業務委託の請求書 ${m} ${sinv.sequence}枚目`, {
    "スタッフが発行": as(CON, () => staffActions.issueStaffInvoiceAction({ invoiceId: sinv.id, issuerName: "名前", issuerAddress: "住所", registrationNumber: "" })),
    "スタッフが発行（2回同時に押す）": as(CON, () => Promise.all([1, 2].map(() => staffActions.issueStaffInvoiceAction({ invoiceId: sinv.id, issuerName: "名前", issuerAddress: "住所", registrationNumber: "" })))),
    "会社が開く": as(ADMIN, () => pay.openStaffInvoiceAction(sinv.id)),
    "承認する": as(ADMIN, async () => { await pay.openStaffInvoiceAction(sinv.id); return pay.reviewStaffInvoiceAction(sinv.id, "approve"); }),
    "差し戻す": as(ADMIN, async () => { await pay.openStaffInvoiceAction(sinv.id); return pay.reviewStaffInvoiceAction(sinv.id, "return", "違う"); }),
    "スタッフが取り下げる": as(CON, () => staffActions.withdrawStaffInvoiceAction(sinv.id)),
    "スタッフが直しを頼む": as(CON, () => staffActions.askStaffInvoiceFixAction(sinv.id, "違う")),
    "承認を取り消す": as(ADMIN, () => pay.unapproveStaffInvoiceAction(sinv.id)),
    "会社が消す": as(ADMIN, () => pay.deleteReceivedStaffInvoiceAction(sinv.id)),
    "月を変える": as(ADMIN, () => pay.changeStaffInvoiceMonthAction(sinv.id, month(pick(MONTHS)))),
  }, pick);
}
async function run(label, ops, pick) {
  const name = pick(Object.keys(ops).flatMap((k) => Array(OFTEN[k] ?? 1).fill(k)));
  let result;
  try {
    result = await ops[name]();
  } catch (e) {
    result = `×${e.message.split("\n").at(-1)}`;
  }
  return [label, name, typeof result === "string" ? result : (JSON.stringify(result) ?? "").slice(0, 100)];
}

// 1手ごとに見ること
async function check() {
  const bad = [];
  for (const r of await sql(`select "shiftId", array_agg(distinct i."periodLabel") as docs from "InvoiceLine" l join "Invoice" i on i.id = l."invoiceId"
      where i.status = 'ISSUED' and "shiftId" is not null group by 1 having count(distinct i.id) > 1`))
    bad.push(`二重請求：${r.shiftId} が、発行済みの請求書 ${r.docs.join("・")} に入っています`);
  // 支払い：発行した明細（スタッフが請求書にしたものを含む）と、明細から作っていない業務委託の請求書
  for (const r of await sql(`select "shiftId", array_agg(doc) as docs from (
      select distinct l."shiftId", s."targetMonth" || 'の' || s.sequence || '枚目の明細' as doc from "SalarySlipLine" l join "SalarySlip" s on s.id = l."salarySlipId" where s.status <> 'DRAFT' and l."shiftId" is not null
      union select distinct w->>'shiftId', v."targetMonth" || 'の業務委託の請求書' from "StaffInvoice" v, jsonb_array_elements(v."workLines") w
        where v.status in ('SUBMITTED','APPROVED','REQUESTED') and not exists (select 1 from "SalarySlip" s where s.id = v."sourceSalarySlipId" and s.status <> 'DRAFT')
    ) x group by 1 having count(*) > 1`))
    bad.push(`二重払い：${r.shiftId} が、${r.docs.join("・")} に入っています`);
  for (const [table, doc, kind] of [["InvoiceLine", "invoiceId", ""], ["SalarySlipLine", "salarySlipId", "and kind = 'SHIFT'"]])
    for (const r of await sql(`select "shiftId" from "${table}" where "shiftId" is not null ${kind} ${doc === "invoiceId" ? "and unit is distinct from 'COUNT'" : ""} group by "shiftId", "${doc}", description having count(*) > 1`))
      bad.push(`同じ書類に2回：${r.shiftId}（${table}）`);
  // スタッフが請求書にした明細と、その請求書の勤務が同じか
  for (const r of await sql(`select s."targetMonth", s.sequence from "SalarySlip" s left join "StaffInvoice" v on v."sourceSalarySlipId" = s.id where s.status in ('INVOICED','REQUESTED') and v.id is null`))
    bad.push(`請求書の無い明細：${r.targetMonth}の${r.sequence}枚目が「請求書にした・確認の依頼中」のままです`);
  const [tee] = await sql(`select "teeBalance" as balance, 25 + coalesce((select sum(amount) from "TeeLedgerEntry" where "companyId" = 'A-co'), 0)::int as ledger from "Company" where id = 'A-co'`);
  if (tee.balance !== tee.ledger || tee.balance < 0) bad.push(`Teeの残高が合いません：残高${tee.balance}・記録から${tee.ledger}`);
  return bad;
}

// 最後に見ること：承認済みの勤務が、書類に入っているか、画面のどこか（未請求・入っていない勤務など）に出ているか
async function checkNothingLost() {
  const invoiceText = [];
  const payText = [];
  // 発行した後に承認した勤務は、次の月の書類を作る時に案内が出るので、次の月まで開く
  for (const n of [1, ...MONTHS]) {
    for (const client of RELS) invoiceText.push(...(await open(invPage, { month: month(n), client })));
    for (const staff of STAFF) {
      const seqs = await prisma.salarySlip.findMany({ where: { staffUserId: staff, targetMonth: month(n) }, select: { sequence: true } });
      for (const seq of new Set([1, ...seqs.map((s) => s.sequence)])) payText.push(...(await open(payPage, { month: month(n), staff, seq: String(seq) })));
    }
  }
  const work = await sql(`select s.id, s."companyRelationshipId" as rel, s."clientBilledManuallyAt" as billed, s."staffUserId" as staff, to_char(s.date, 'YYYY-MM-DD') as date from "Shift" s join "WorkReport" r on r."shiftId" = s.id where r."approvalStatus" = 'APPROVED' and r.outcome = 'WORKED' and s.status = 'CONFIRMED'`);
  const ids = async (text) => new Set((await sql(text)).map((r) => r.id));
  const onInvoice = await ids(`select distinct "shiftId" as id from "InvoiceLine" where "shiftId" is not null union select jsonb_array_elements_text("excludedShiftIds") from "Invoice"`);
  const onPay = await ids(`select distinct "shiftId" as id from "SalarySlipLine" where "shiftId" is not null union select jsonb_array_elements_text("excludedShiftIds") from "SalarySlip" union select w->>'shiftId' from "StaffInvoice" v, jsonb_array_elements(v."workLines") w where v.status in ('SUBMITTED','APPROVED','REQUESTED')`);
  const seen = (texts, id) => texts.includes(id) || texts.includes(`R${id}`);
  const bad = [];
  for (const w of work) {
    if (w.rel && !w.billed && !onInvoice.has(w.id) && !seen(invoiceText, w.id)) bad.push(`請求漏れに気づけない：${w.id} が、請求書のどの画面にも出てきません`);
    if (!onPay.has(w.id) && !seen(payText, w.id) && !(await laterPart(w))) bad.push(`払い漏れに気づけない：${w.id} が、明細のどの画面にも出てきません`);
  }
  return bad;
}

// 「◯日まで」で区切った明細の、後ろの分（［次の分を作る］が出ているか、下書きなので日付を直せる）
async function laterPart(w) {
  const slip = await prisma.salarySlip.findFirst({ where: { staffUserId: w.staff, targetMonth: w.date.slice(0, 7) }, orderBy: { sequence: "desc" } });
  if (!slip) return false;
  if (slip.status === "DRAFT") return Boolean(slip.periodEnd && slip.periodEnd < w.date);
  const next = await payroll.nextSalarySlipStart(slip);
  return Boolean(next);
}

// --seed で調べる時に、残った書類の様子を出す
async function describe() {
  for (const r of await sql(`select s."staffUserId" as who, s."targetMonth" as m, s.sequence as seq, s.status, s."periodEnd" as until, s."excludedShiftIds" as excluded, s."includedShiftIds" as included, (select json_agg(l."shiftId") from "SalarySlipLine" l where l."salarySlipId" = s.id and l."shiftId" is not null) as shifts from "SalarySlip" s order by 1,2,3`)) console.log(JSON.stringify(r));
  for (const r of await sql(`select i."companyRelationshipId" as who, i."periodLabel" as m, i.status, i."excludedShiftIds" as excluded, i."includedEarlierShiftIds" as included, (select json_agg(l."shiftId") from "InvoiceLine" l where l."invoiceId" = i.id and l."shiftId" is not null) as shifts from "Invoice" i order by 1,2`)) console.log(JSON.stringify(r));
  for (const r of await sql(`select "targetMonth" as m, sequence as seq, status, "workLines" as lines from "StaffInvoice"`)) console.log(JSON.stringify(r).slice(0, 500));
}

const failures = [];
const report = (text) => {
  failures.push(text);
  console.log(`FAIL ${text}`);
};
const used = new Map();
let steps = 0;
for (let n = FROM; n < FROM + RUNS; n++) {
  await seed();
  const rnd = random(n);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const log = [];
  // 1通りごとに、請求書・明細・業務委託のどれかに集中する
  const focus = [
    { rel: RELS[0], staff: "A-staff1", kinds: ["invoice", "invoice", "invoice", "invoice", "invoice", "invoice", "report", "shift"] },
    { rel: RELS[1], staff: "A-con", kinds: ["slip", "slip", "slip", "slip", "staff", "staff", "submit", "submit", "report"] },
    { rel: RELS[0], staff: pick(["A-staff1", "A-conproxy"]), kinds: ["slip", "slip", "slip", "slip", "slip", "report", "shift"] },
    { rel: RELS[1], staff: "A-con", kinds: ["invoice", "invoice", "slip", "slip", "report", "shift", "staff"] },
  ][n % 4];
  // 続いた2か月に絞ると、「前の月の分」と「その月の書類」がぶつかりやすい
  focus.months = n % 3 ? [-1, -2] : [0, -1];
  let bad = [];
  for (let i = 0; i < STEPS && !bad.length; i++) {
    try {
      const done = await step(pick, (p) => rnd() < p, focus);
      log.push(done.join("｜"));
      const key = `${done[0].split(" ")[0]}：${done[1]}`;
      const ok = !/^×|"ok":false|"status":"error"/.test(done[2] ?? "");
      used.set(key, (used.get(key) ?? 0) + (ok ? 1 : 0));
    } catch (e) {
      bad.push(`画面が開けません：${e.message.split("\n").at(-1)}${only ? e.stack : ""}`);
    }
    steps++;
    bad.push(...(await check()));
  }
  if (!bad.length) bad = await checkNothingLost().then(async (lost) => [...lost, ...(await check())]);
  if (only) {
    console.log(log.join("\n"));
    await describe();
  }
  if (bad.length) report(`種${n}（${log.length}手目）：${bad.slice(0, 4).join(" ／ ")}\n${log.slice(-6).map((l) => `        ${l}`).join("\n")}`);
}
if (process.argv.includes("--list")) for (const [k, v] of [...used].sort()) console.log(`${String(v).padStart(4)}回できた　${k}`);
console.log(`${RUNS}通りの順番で、合わせて${steps}手を試しました`);
console.log(failures.length ? `お金の確認：${failures.length}件の問題` : "OK   お金の確認：二重も抜けも、1つもありませんでした");
process.exit(failures.length ? 1 : 0);
