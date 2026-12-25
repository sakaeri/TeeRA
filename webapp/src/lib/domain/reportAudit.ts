import "server-only";
import { prisma } from "@/lib/prisma";

// 以前の不具合で勤務時間がおかしくなった業務報告が残っていないかを数える（読むだけで、何も直さない）。
// 結果は公開のログに出るので、件数か、名前の無い日付・時間だけを返す。
//  zero … 出勤なのに実働0分（夜勤を会社が直した時に0時間になったもの）
//  tooLong … 出勤から退勤まで20時間以上（日をまたいだ退勤を直して1日多くなったもの）
//  changedAfterSubmit … 提出した後に「勤務開始」が押され、出勤時刻が変わったもの
export async function countOddReports() {
  const [row] = await prisma.$queryRaw<Record<string, bigint>[]>`
    SELECT
      count(*) FILTER (WHERE "computedMinutes" <= 0) AS zero,
      count(*) FILTER (WHERE "computedMinutes" <= 0 AND "approvalStatus" = 'APPROVED') AS "zeroApproved",
      count(*) FILTER (WHERE "clockOut" - "clockIn" >= interval '20 hours') AS "tooLong",
      count(*) FILTER (WHERE "clockOut" - "clockIn" >= interval '20 hours' AND "approvalStatus" = 'APPROVED') AS "tooLongApproved",
      count(*) FILTER (WHERE "clockIn" = "clockInPunchedAt" AND "clockInPunchedAt" > "submittedAt") AS "changedAfterSubmit",
      count(*) AS checked
    FROM "WorkReport"
    WHERE outcome = 'WORKED' AND "submittedAt" IS NOT NULL`;
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, Number(v)]));
}

// 上で数えた勤務の日付・勤務時間・承認の状態だけ（名前・会社・IDは出さない）
export async function listOddReports() {
  const rows = await prisma.$queryRaw<{ date: string; clockIn: string | null; clockOut: string | null; breakMinutes: number; computedMinutes: number; approvalStatus: string }[]>`
    SELECT to_char(s.date, 'YYYY-MM-DD') AS date,
      to_char(r."clockIn" + interval '9 hours', 'MM-DD HH24:MI') AS "clockIn",
      to_char(r."clockOut" + interval '9 hours', 'MM-DD HH24:MI') AS "clockOut",
      r."breakMinutes", r."computedMinutes", r."approvalStatus"::text AS "approvalStatus"
    FROM "WorkReport" r JOIN "Shift" s ON s.id = r."shiftId"
    WHERE r.outcome = 'WORKED' AND r."submittedAt" IS NOT NULL
      AND (r."computedMinutes" <= 0 OR r."clockOut" - r."clockIn" >= interval '20 hours')
    ORDER BY s.date DESC
    LIMIT 20`;
  return { reports: rows };
}
