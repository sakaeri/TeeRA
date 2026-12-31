import "server-only";
import { prisma } from "@/lib/prisma";
import { todayJst } from "@/lib/date";
import type { Prisma } from "@/generated/prisma/client";

type Tx = Prisma.TransactionClient;

// 上書き(override)で既存シフトをSUPERSEDEDにする際は、そのシフトの発生元
// (公開募集の確定枠 / マッチ済みのシフト希望)も一緒に解放する。ここを怠ると
// 元のシフトは一覧から消えるのに募集側のfilledカウントだけ残ってしまい、
// 「1/1なのに確定スタッフが誰もいない」という不整合になる（cancelShiftと
// 同じ考え方 — 発生元を必ず巻き戻す）。
async function supersedeShift(
  tx: Tx,
  params: { shiftId: string; newShiftId: string; confirmedByUserId: string },
) {
  await tx.shift.update({ where: { id: params.shiftId }, data: { status: "SUPERSEDED" } });
  await tx.conflictOverride.create({
    data: {
      newShiftId: params.newShiftId,
      overriddenShiftId: params.shiftId,
      confirmedByUserId: params.confirmedByUserId,
    },
  });

  const entry = await tx.recruitmentEntry.findFirst({ where: { resultingShiftId: params.shiftId } });
  if (entry) {
    await tx.recruitmentEntry.update({ where: { id: entry.id }, data: { status: "REJECTED" } });
  }

  const matchedRequest = await tx.shiftRequest.findFirst({ where: { matchedShiftId: params.shiftId } });
  if (matchedRequest) {
    await tx.shiftRequest.update({
      where: { id: matchedRequest.id },
      data: { status: "PENDING", matchedShiftId: null },
    });
  }
}

function timeToMinutes(t: string) {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

// 過去のエントリーや募集情報は一切変更なし — once a date has passed, the shift/
// recruitment/entry record is locked: no cancel, no edit, no fill. "Today" is
// still mutable. Dates are stored as @db.Date (UTC midnight), so compare
// against today's own UTC midnight.
export function isPastDate(date: Date) {
  const today = new Date(`${todayJst()}T00:00:00.000Z`);
  return date.getTime() < today.getTime();
}

type TimeRange = { startTime: string | null; endTime: string | null; isAllDay: boolean; isUndecided: boolean };

// 終わりが始まりより前の時刻なら、翌日まで続く勤務（22:00〜5:00）
function isOvernight(t: TimeRange) {
  return !t.isAllDay && !t.isUndecided && Boolean(t.startTime && t.endTime) && timeToMinutes(t.endTime!) < timeToMinutes(t.startTime!);
}

const DAY_MINUTES = 24 * 60;

// その日の0時から数えた分。日をまたぐ勤務の終わりは24時間を足す。時刻が決まっていなければ null
function rangeMinutes(t: TimeRange) {
  if (t.isAllDay || t.isUndecided || !t.startTime || !t.endTime) return null;
  return { start: timeToMinutes(t.startTime), end: timeToMinutes(t.endTime) + (isOvernight(t) ? DAY_MINUTES : 0) };
}

// Two shifts overlap only when their time ranges actually intersect — a shift
// ending at 03:00 followed by one starting at 03:00 is adjacent, not
// overlapping (explicitly confirmed in design chat17). All-day/undecided
// shifts are treated as spanning the whole day for conflict purposes.
// 2つは同じ日の勤務。日をまたぐ勤務と隣の日の勤務は findConflictingShifts で見る
export function timeRangesOverlap(a: TimeRange, b: TimeRange, bufferMinutes = 0) {
  const ra = rangeMinutes(a);
  const rb = rangeMinutes(b);
  if (!ra || !rb) return true;
  return ra.start - bufferMinutes < rb.end && rb.start < ra.end + bufferMinutes;
}

// findConflictingShiftsの重複警告用 — 現場移動時間を見込み、確定シフトの
// 前後にこの分数だけ余白を持たせてから重複判定する（あくまで警告の閾値
// であり、timeRangesOverlap自体の「隣接は重複ではない」という定義は
// 変えない）。
const CONFLICT_WARNING_BUFFER_MINUTES = 60;

// 隣の日の勤務（dayOffset：-1＝前の日、1＝次の日）と重なるか。どちらかが日をまたぐ時だけ見る
function overlapsNeighborDay(a: TimeRange, b: TimeRange, dayOffset: number, bufferMinutes: number) {
  if (!isOvernight(dayOffset < 0 ? b : a)) return false;
  const ra = rangeMinutes(a);
  const rb = rangeMinutes(b);
  if (!ra || !rb) return false;
  const shift = dayOffset * DAY_MINUTES;
  return ra.start - bufferMinutes < rb.end + shift && rb.start + shift < ra.end + bufferMinutes;
}

// 依頼主の取り消しで「調整中」になっているシフトは、同じ日に別のシフトへ
// 入れた（＝振り替えた）時点で役目を終えるので、取り消し扱いにする。
// キャンセル料の記録（ShiftCancellation）は残るので請求には影響しない。
export async function releaseHeldShiftsOnReassign(client: Tx | typeof prisma, staffUserId: string, date: Date) {
  await client.shift.updateMany({ where: { staffUserId, date, status: "ON_HOLD" }, data: { status: "CANCELLED" } });
}

// もう働いている（出勤を押した・出勤の報告が出ている）シフトの報告。解除や入れ替えをすると、本人が勤務を終えられなくなったり、
// 消えたはずの勤務の給料が残ったりするので、触らない。
export const WORK_STARTED_REPORT = {
  outcome: "WORKED",
  OR: [{ submittedAt: { not: null } }, { clockIn: { not: null } }],
} satisfies Prisma.WorkReportWhereInput;

function workStarted(report: { outcome: string; submittedAt: Date | null; clockIn: Date | null } | null | undefined) {
  return Boolean(report && report.outcome === "WORKED" && (report.submittedAt || report.clockIn));
}

export type ConflictView = {
  id: string;
  startTime: string | null;
  endTime: string | null;
  // 隣の日の夜勤などと重なった時だけ（"YYYY-MM-DD"）
  otherDate?: string;
  // 確認して続けると、新しいシフトに入れ替わって消えるか（他社のシフトは消えずに残る）
  replaced: boolean;
  // もう出勤している（報告が出ている）ので、入れ替えずに残る（自社のシフトだけ）
  worked?: boolean;
};

// 重なったシフトのうち、画面に渡してよい項目だけにする。掛け持ちの人では他社の
// シフトも含まれるため、備考・業務内容などの中身は渡さない。
export function toConflictView(
  shift: { id: string; companyId: string; companyRelationshipId: string | null; startTime: string | null; endTime: string | null; date: Date;
    workReport?: { outcome: string; submittedAt: Date | null; clockIn: Date | null } | null;
  },
  scope: { companyId: string; companyRelationshipId?: string },
  // これから作るシフトの日
  date: Date,
): ConflictView {
  const sameDay = shift.date.getTime() === date.getTime();
  const inScope =
    shift.companyId === scope.companyId && (!scope.companyRelationshipId || shift.companyRelationshipId === scope.companyRelationshipId);
  const worked = inScope && workStarted(shift.workReport);
  return {
    id: shift.id,
    startTime: shift.startTime,
    endTime: shift.endTime,
    ...(sameDay ? {} : { otherDate: shift.date.toISOString().slice(0, 10) }),
    // 隣の日のシフトは入れ替えずに残す
    replaced: sameDay && inScope && !worked,
    ...(worked ? { worked: true } : {}),
  };
}

// 重なりを確認して続けた時、新しいシフトに入れ替わる分を取り消す。渡されたIDのうち、
// 同じ会社・同じスタッフ・同じ日の確定シフトだけが対象（他社のシフトと、もう出勤しているシフトには触れない）。
export async function supersedeOverriddenShifts(
  tx: Tx,
  params: {
    overrideShiftIds: string[] | undefined;
    companyId: string;
    companyRelationshipId?: string;
    staffUserId: string;
    date: Date;
    newShiftId: string;
    confirmedByUserId: string;
  },
) {
  if (!params.overrideShiftIds?.length) return;
  const targets = await tx.shift.findMany({
    where: {
      id: { in: params.overrideShiftIds, not: params.newShiftId },
      companyId: params.companyId,
      companyRelationshipId: params.companyRelationshipId,
      staffUserId: params.staffUserId,
      date: params.date,
      status: "CONFIRMED",
      NOT: { workReport: { is: WORK_STARTED_REPORT } },
    },
    select: { id: true },
  });
  for (const { id } of targets) {
    await supersedeShift(tx, { shiftId: id, newShiftId: params.newShiftId, confirmedByUserId: params.confirmedByUserId });
  }
}

export async function findConflictingShifts(
  client: Tx | typeof prisma,
  params: {
    staffUserId: string;
    date: Date;
    startTime: string | null;
    endTime: string | null;
    isAllDay: boolean;
    isUndecided: boolean;
    excludeShiftId?: string;
    // 前後の余白（無ければ警告用の1時間）
    bufferMinutes?: number;
  },
) {
  const buffer = params.bufferMinutes ?? CONFLICT_WARNING_BUFFER_MINUTES;
  const dayMs = 24 * 3600e3;
  const nearbyShifts = await client.shift.findMany({
    where: {
      staffUserId: params.staffUserId,
      // 日をまたぐ勤務は、隣の日の勤務とも重なる
      date: { gte: new Date(params.date.getTime() - dayMs), lte: new Date(params.date.getTime() + dayMs) },
      status: "CONFIRMED",
      id: params.excludeShiftId ? { not: params.excludeShiftId } : undefined,
    },
    include: { workReport: { select: { outcome: true, submittedAt: true, clockIn: true } } },
  });

  // 警告であって強制ブロックではない（管理者は確認のうえ続行できる）ため、
  // 現場移動時間を見込んで前後1時間の余白を持たせて判定する — ぴったり
  // 隣接するシフトも「確認してください」の対象にする。
  return nearbyShifts.filter((s) => {
    const dayOffset = Math.round((s.date.getTime() - params.date.getTime()) / dayMs);
    return dayOffset === 0
      ? timeRangesOverlap(params, s, buffer)
      : overlapsNeighborDay(params, s, dayOffset, buffer);
  });
}

// 休み希望を出している日にアサインしようとした時、会社側に一度確認を
// 挟むための判定。findConflictingShifts(シフトの重複)とは別の軸のチェック
// — 休み希望自体は会社の承認を必要としない記録だが、それでもアサイン
// しようとした場合だけ「本当にいいですか」と聞く。
export async function findPendingOffRequest(client: Tx | typeof prisma, staffUserId: string, date: Date) {
  return client.shiftRequest.findFirst({
    where: { staffUserId, desire: "OFF", status: "PENDING", dates: { has: date } },
  });
}

// 出勤希望を出している日にシフトが作られた/アサインされた時、その希望を
// 自動的に「対応済み」(MATCHED)にする — 以前あった「マッチさせる」で
// 時間だけ選んで確定する独立操作は廃止し、実際のシフト作成/アサイン
// そのものを確定操作として扱う(どの依頼主のどの業務にマッチするのかが
// わかった状態でしか確定できないようにするため)。
// 1件のShiftRequestが複数日をまとめて持てるため(dates: DateTime[])、その
// うちの1日だけが確定した場合は対象の日だけを切り出して別行にする —
// status/matchedShiftIdは行単位なので、そのまま更新すると未確定のまま
// 残っているはずの他の日まで一緒にMATCHED扱いになってしまう。
export async function autoResolveMatchingWorkRequest(
  tx: Tx,
  params: { staffUserId: string; companyId: string; date: Date; shiftId: string },
) {
  const request = await tx.shiftRequest.findFirst({
    where: {
      staffUserId: params.staffUserId,
      companyId: params.companyId,
      desire: "WORK",
      status: "PENDING",
      dates: { has: params.date },
    },
  });
  if (!request) return;

  const remainingDates = request.dates.filter((d) => d.getTime() !== params.date.getTime());

  if (remainingDates.length === 0) {
    await tx.shiftRequest.update({
      where: { id: request.id },
      data: { status: "MATCHED", matchedShiftId: params.shiftId },
    });
  } else {
    await tx.shiftRequest.update({
      where: { id: request.id },
      data: { dates: remainingDates },
    });
    await tx.shiftRequest.create({
      data: {
        staffUserId: request.staffUserId,
        companyId: request.companyId,
        teamId: request.teamId,
        desire: "WORK",
        dates: [params.date],
        note: request.note,
        status: "MATCHED",
        matchedShiftId: params.shiftId,
      },
    });
  }
}

// シフトを作成 (company-initiated assign). Runs the overlap conflict check —
// this check is intentionally NOT applied to staff self-apply flows
// (applyToRecruitment), which is a known, deliberately-unresolved gap
// carried over from the design (chat27/31).
// companyRelationshipIdが指定された場合（＝依頼主へのアサイン）、配属記録
// (StaffPlacement)も一緒に登録する — 派遣会社が能動的にアサインする操作
// （このシフト作成とオーダーへのアサイン）は配属になる、というルール。
// 公開募集への自己応募(applyToRecruitment)はこの対象外（フリーのまま）。
export async function createAssignedShift(params: {
  companyId: string;
  teamId?: string;
  staffUserId: string;
  date: Date;
  startTime: string | null;
  endTime: string | null;
  isAllDay: boolean;
  isUndecided: boolean;
  note?: string;
  confirmedByUserId: string;
  overrideShiftIds?: string[]; // set when the caller has already confirmed the override(s) with staff — one entry per conflicting shift being superseded
  overrideOnlyRelationshipId?: string; // 指定した取引先の現場のシフトだけを入れ替える（依頼主が派遣会社の名義で作る時）
  confirmedDespiteOffRequest?: boolean; // set when the caller has already confirmed assigning despite a pending 休み希望
  companyRelationshipId?: string; // set for 取引先オーダー (source becomes CLIENT, billable on that client's invoice)
  taskName?: string; // 業務内容 — 単価は保持しない。給与/請求計算時にその都度参照される
  createdByCompanyId?: string; // シフトを入れた会社（依頼主のカレンダーに「派遣会社が入力」と出すため）
}) {
  return prisma.$transaction(async (tx) => {
    // 同じスタッフ×日付への重複チェック(findConflictingShifts)とアサイン
    // 作成の間に別のリクエストが割り込むと、両方とも「重複なし」を見た
    // まま2件とも作成されてしまう(TOCTOU)。この組み合わせのアドバイザリ
    // ロックで直列化し、後勝ちの呼び出しはロック取得後に再度チェックして
    // 初めて見える重複を正しく検出できるようにする(startStaffContractと
    // 同じ考え方)。
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${params.staffUserId} || ':' || ${params.date.toISOString()}))`;

    if (!params.confirmedDespiteOffRequest) {
      const offRequest = await findPendingOffRequest(tx, params.staffUserId, params.date);
      if (offRequest) {
        return { status: "off_request" as const, offRequest };
      }
    }

    const conflicts = await findConflictingShifts(tx, {
      staffUserId: params.staffUserId,
      date: params.date,
      startTime: params.startTime,
      endTime: params.endTime,
      isAllDay: params.isAllDay,
      isUndecided: params.isUndecided,
    });

    if (conflicts.length > 0 && !params.overrideShiftIds?.length) {
      return { status: "conflict" as const, conflicts };
    }

    const created = await tx.shift.create({
      data: {
        companyId: params.companyId,
        createdByCompanyId: params.createdByCompanyId,
        teamId: params.teamId,
        staffUserId: params.staffUserId,
        source: params.companyRelationshipId ? "CLIENT" : "INHOUSE",
        companyRelationshipId: params.companyRelationshipId,
        taskName: params.taskName,
        date: params.date,
        startTime: params.startTime,
        endTime: params.endTime,
        isAllDay: params.isAllDay,
        isUndecided: params.isUndecided,
        note: params.note,
        noteForStaff: Boolean(params.note?.trim()),
        createdVia: "ASSIGN",
      },
    });
    await releaseHeldShiftsOnReassign(tx, params.staffUserId, params.date);

    if (params.companyRelationshipId) {
      await tx.staffPlacement.upsert({
        where: {
          staffUserId_companyRelationshipId: {
            staffUserId: params.staffUserId,
            companyRelationshipId: params.companyRelationshipId,
          },
        },
        create: { staffUserId: params.staffUserId, companyRelationshipId: params.companyRelationshipId },
        // 配属解除(active=false)されていても、能動的なアサインで再配属される
        update: { active: true, endedAt: null },
      });
    }

    await supersedeOverriddenShifts(tx, {
      overrideShiftIds: params.overrideShiftIds,
      companyId: params.companyId,
      companyRelationshipId: params.overrideOnlyRelationshipId,
      staffUserId: params.staffUserId,
      date: params.date,
      newShiftId: created.id,
      confirmedByUserId: params.confirmedByUserId,
    });

    await autoResolveMatchingWorkRequest(tx, {
      staffUserId: params.staffUserId,
      companyId: params.companyId,
      date: params.date,
      shiftId: created.id,
    });

    return { status: "created" as const, shift: created };
  });
}

// companyRelationshipIdが指定された場合、絞り込み方向は関係の向きで決まる
// (自社が"agencyCompanyId"側＝依頼主なら、その依頼主向けオーダーのシフトを
// companyRelationshipIdで直接絞る／自社が"clientCompanyId"側＝派遣会社なら、
// その派遣会社から配属記録のあるスタッフの自社内(INHOUSE)シフトを絞る)。
export async function listShiftsForMonth(params: {
  companyId: string;
  year: number;
  month: number; // 1-12
  teamId?: string;
  // チームマネージャー/リーダーが会社側の管理画面を見るとき、自分が
  // 所属しないチームのシフトは見えないようにする絞り込み（本部管理者/
  // 編集者はundefinedのまま渡され、無制限）。teamIdによる単一チームの
  // 絞り込みと共存できるよう別パラメータにしている。
  restrictToTeamIds?: string[];
  companyRelationshipId?: string;
}) {
  const start = new Date(Date.UTC(params.year, params.month - 1, 1));
  const end = new Date(Date.UTC(params.year, params.month, 1));

  const own: Prisma.ShiftWhereInput = {
    companyId: params.companyId,
    teamId: params.teamId ?? (params.restrictToTeamIds ? { in: params.restrictToTeamIds } : undefined),
  };
  // 派遣会社が自社（依頼主）の現場に入れたシフト（派遣会社名義）。シフトは
  // 派遣会社・スタッフ・依頼主の三者で共有するため、依頼主のカレンダーにも出す。
  // チームでの絞り込みは依頼主側のチームとは関係がないので、全体表示の時だけ。
  let clientSite: Prisma.ShiftWhereInput | null =
    params.teamId || params.restrictToTeamIds
      ? null
      : {
          source: "CLIENT",
          companyId: { not: params.companyId },
          companyRelationship: { clientCompanyId: params.companyId },
        };

  if (params.companyRelationshipId) {
    const rel = await prisma.companyRelationship.findUniqueOrThrow({ where: { id: params.companyRelationshipId } });
    if (rel.agencyCompanyId === params.companyId) {
      own.companyRelationshipId = params.companyRelationshipId;
      clientSite = null;
    } else if (rel.clientCompanyId === params.companyId) {
      const placements = await prisma.staffPlacement.findMany({
        where: { companyRelationshipId: params.companyRelationshipId },
        select: { staffUserId: true },
      });
      own.staffUserId = { in: placements.map((p) => p.staffUserId) };
      own.source = "INHOUSE";
      if (clientSite) clientSite.companyRelationshipId = params.companyRelationshipId;
    }
  }

  const where: Prisma.ShiftWhereInput = {
    date: { gte: start, lt: end },
    status: { notIn: ["SUPERSEDED", "CANCELLED"] },
    OR: clientSite ? [own, clientSite] : [own],
  };

  return prisma.shift.findMany({
    where,
    include: {
      staff: true,
      workReport: true,
      companyRelationship: { include: { clientCompany: true, agencyCompany: true } },
      cancellation: true,
    },
    orderBy: [{ date: "asc" }, { startTime: "asc" }],
  });
}

// キャンセル・上書きで外れたシフト/募集枠の履歴。物理削除はしておらず
// status(SUPERSEDED/CANCELLED)を変えているだけなので、各カード下部に薄く
// 出す「変更履歴」表示のためだけに別途取得する（通常の一覧には出さない）。
// publicRecruitmentIdの有無は問わない — 募集経由でない手動アサインの
// キャンセルもスタッフシフトタブの履歴に含める。
export async function listShiftHistoryForMonth(params: {
  companyId: string;
  year: number;
  month: number;
  teamId?: string;
  restrictToTeamIds?: string[];
  // 依頼主で絞り込んでいるときは、その依頼主の分だけ
  companyRelationshipId?: string;
}) {
  const start = new Date(Date.UTC(params.year, params.month - 1, 1));
  const end = new Date(Date.UTC(params.year, params.month, 1));

  const own: Prisma.ShiftWhereInput = {
    companyId: params.companyId,
    teamId: params.teamId ?? (params.restrictToTeamIds ? { in: params.restrictToTeamIds } : undefined),
  };
  // 派遣会社が自社（依頼主）の現場・オーダーに入れて、その後に解除・変更したシフト
  // （派遣会社名義）も、依頼主の履歴に出す。カレンダー本体（listShiftsForMonth）と
  // 同じく三者で共有する。チームの絞り込みは依頼主側のチームとは関係がないので全体表示の時だけ
  let clientSite: Prisma.ShiftWhereInput | null =
    params.teamId || params.restrictToTeamIds
      ? null
      : {
          source: "CLIENT",
          companyId: { not: params.companyId },
          companyRelationship: { clientCompanyId: params.companyId },
        };
  if (params.companyRelationshipId) {
    const rel = await prisma.companyRelationship.findUniqueOrThrow({ where: { id: params.companyRelationshipId } });
    if (rel.agencyCompanyId === params.companyId) {
      own.companyRelationshipId = params.companyRelationshipId;
      clientSite = null;
    } else if (clientSite) {
      clientSite.companyRelationshipId = params.companyRelationshipId;
      own.companyRelationshipId = params.companyRelationshipId;
    }
  }

  return prisma.shift.findMany({
    where: {
      OR: clientSite ? [own, clientSite] : [own],
      date: { gte: start, lt: end },
      // 調整中（依頼主の取り消し後、振り替えるか未定）も、取り消された
      // 事実が分かるよう履歴に出す
      status: { in: ["SUPERSEDED", "CANCELLED", "ON_HOLD"] },
    },
    include: {
      staff: true,
      // 移動元の会社／募集名を「変更履歴」に出すため辿る（移動先は既に
      // その枠のカードに正式に表示されるので不要 — 出すのは変更前の情報のみ）。
      publicRecruitment: { include: { company: true } },
      // 勤務先（依頼主名）・派遣会社名と、取り消しの理由・キャンセル料
      companyRelationship: { include: { clientCompany: true, agencyCompany: true } },
      cancellation: true,
      // 「別の枠に変更」の移動先（どの枠に移ったかを履歴に添える）
      supersededBy: {
        include: {
          newShift: {
            include: { publicRecruitment: { include: { company: true } }, companyRelationship: { include: { clientCompany: true, agencyCompany: true } } },
          },
        },
      },
    },
    orderBy: [{ date: "asc" }, { updatedAt: "asc" }],
  });
}

// ［削除する］で消したシフトの記録（カレンダーの変更履歴に「削除」として出す）
export async function listShiftDeletionLogsForMonth(params: { companyId: string; year: number; month: number }) {
  const start = new Date(Date.UTC(params.year, params.month - 1, 1));
  const end = new Date(Date.UTC(params.year, params.month, 1));
  return prisma.shiftDeletionLog.findMany({
    where: { companyId: params.companyId, shiftDate: { gte: start, lt: end } },
    orderBy: [{ shiftDate: "asc" }, { createdAt: "asc" }],
  });
}

// スタッフのカレンダーは「今アクティブな会社」ではなく、所属する全社分を
// まとめて1つに表示する（スタッフ画面はその人個人の所有物で、会社側の
// ように会社ごとに視点を切り替えるものではないため）。companyIdsは
// listMyMembershipsで取得した、そのスタッフが所属する全社のID一覧。
export async function listStaffShiftsForMonth(params: {
  staffUserId: string;
  companyIds: string[];
  year: number;
  month: number;
}) {
  const start = new Date(Date.UTC(params.year, params.month - 1, 1));
  const end = new Date(Date.UTC(params.year, params.month, 1));

  return prisma.shift.findMany({
    where: {
      staffUserId: params.staffUserId,
      companyId: { in: params.companyIds },
      date: { gte: start, lt: end },
      status: { notIn: ["SUPERSEDED", "CANCELLED"] },
    },
    include: {
      company: true,
      workReport: true,
      companyRelationship: { include: { clientCompany: true } },
      publicRecruitment: { include: { announcements: { orderBy: { createdAt: "asc" } } } },
    },
    orderBy: [{ date: "asc" }, { startTime: "asc" }],
  });
}

// 会社がシフトを解除して休みになった日（スタッフのカレンダーで「休み（シフトなし）」と出す）。
// 同じ日にほかのシフトがある日（別の勤務先に振り替えた等）は出さない。
export async function listStaffReleasedShiftsForMonth(params: {
  staffUserId: string;
  companyIds: string[];
  year: number;
  month: number;
}) {
  const start = new Date(Date.UTC(params.year, params.month - 1, 1));
  const end = new Date(Date.UTC(params.year, params.month, 1));
  const [cancelled, active] = await Promise.all([
    prisma.shift.findMany({
      where: { staffUserId: params.staffUserId, companyId: { in: params.companyIds }, date: { gte: start, lt: end }, status: "CANCELLED" },
      include: { company: true, companyRelationship: { include: { clientCompany: true } } },
      orderBy: [{ date: "asc" }, { startTime: "asc" }],
    }),
    prisma.shift.findMany({
      where: { staffUserId: params.staffUserId, date: { gte: start, lt: end }, status: { in: ["CONFIRMED", "ON_HOLD"] } },
      select: { date: true },
    }),
  ]);
  const busy = new Set(active.map((s) => s.date.toISOString().slice(0, 10)));
  const seen = new Set<string>();
  return cancelled
    .map((s) => ({
      id: s.id,
      date: s.date.toISOString().slice(0, 10),
      companyId: s.companyId,
      workplaceName: s.companyRelationship?.clientCompany?.name ?? s.companyRelationship?.proxyName ?? s.company.name,
    }))
    .filter((s) => {
      if (busy.has(s.date)) return false;
      // 同じ日に同じ勤務先の解除が何件あっても1つだけ
      const key = `${s.date}|${s.workplaceName}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

// 希望を出す (staff self-submitted availability). Treated as confirmed on
// submission — the employer only decides how/whether to match it to a slot,
// not whether to approve the request itself (chat9).
export async function submitShiftRequest(params: {
  staffUserId: string;
  companyId: string;
  teamId?: string;
  desire: "WORK" | "OFF";
  dates: Date[];
  note?: string;
  usePaidLeave?: boolean;
}) {
  return prisma.shiftRequest.create({
    data: {
      staffUserId: params.staffUserId,
      companyId: params.companyId,
      teamId: params.teamId,
      desire: params.desire,
      dates: params.dates,
      note: params.note,
      usePaidLeave: params.desire === "OFF" && Boolean(params.usePaidLeave),
    },
  });
}

export async function listShiftRequests(params: { companyId: string; status?: "PENDING" | "MATCHED" | "DISMISSED" }) {
  return prisma.shiftRequest.findMany({
    where: { companyId: params.companyId, status: params.status },
    include: { staff: true },
    orderBy: { createdAt: "asc" },
  });
}

// 提出済みのシフト希望が会社側でどう反映されるか（マッチ/見送り）待ちの間、
// スタッフ本人のカレンダーにも「回答待ち」として見えるようにする。マッチ
// 済みになった時点で実際のShiftが作られそちらに表示が移るため対象外。
// DISMISSED（会社が見送った）は、本人に何も知らせず消してしまうと「消えた
// 理由が分からない」ため、軽い「今回は見送られました」表示のためにここでも
// 取得する。
export async function listOwnPendingShiftRequests(params: { staffUserId: string; companyIds: string[] }) {
  return prisma.shiftRequest.findMany({
    where: {
      staffUserId: params.staffUserId,
      companyId: { in: params.companyIds },
      status: { in: ["PENDING", "DISMISSED"] },
    },
    include: { company: true },
    orderBy: { createdAt: "desc" },
  });
}

// 会社側の「見送る」操作 — 複数日をまとめて持つ1行のうち、この日付分だけを
// DISMISSEDへ切り出す（autoResolveMatchingWorkRequestと同じ、1行=複数日
// なので特定の日だけ確定/見送りする時は行を分割する必要があるパターン）。
export async function dismissShiftRequest(params: { requestId: string; companyId: string; date: Date }) {
  return prisma.$transaction(async (tx) => {
    const request = await tx.shiftRequest.findFirst({
      where: {
        id: params.requestId,
        companyId: params.companyId,
        desire: "WORK",
        status: "PENDING",
        dates: { has: params.date },
      },
    });
    if (!request) throw new Error("shift_request_not_found");

    const remainingDates = request.dates.filter((d) => d.getTime() !== params.date.getTime());

    if (remainingDates.length === 0) {
      await tx.shiftRequest.update({ where: { id: request.id }, data: { status: "DISMISSED" } });
    } else {
      await tx.shiftRequest.update({ where: { id: request.id }, data: { dates: remainingDates } });
      await tx.shiftRequest.create({
        data: {
          staffUserId: request.staffUserId,
          companyId: request.companyId,
          teamId: request.teamId,
          desire: "WORK",
          dates: [params.date],
          note: request.note,
          status: "DISMISSED",
        },
      });
    }
  });
}

// 解除 — cancel any CONFIRMED shift the caller's company owns, not just
// recruitment-originated ones. A client cancelling on short notice is
// exactly the case that needs this: the admin cancels the existing shift
// and re-assigns someone else, so this reopens whatever produced the shift
// rather than leaving it stranded — a PublicRecruitment entry (filled count
// drops so the slot can be refilled) or a matched ShiftRequest (goes back to
// PENDING so it can be rematched). No Tee refund logic here; only
// stopOrDeleteRecruitment/updateMaxEntries touch locked Tee.
export async function cancelShift(params: {
  shiftId: string;
  actorCompanyId: string;
  actorUserId?: string;
  // 依頼主都合（電話等で受けた取り消し）として記録する場合のキャンセル料。
  // 未指定なら自社都合の解除で、キャンセル料の記録は作らない。
  clientCancellationFee?: number;
  // trueなら休みにせず「調整中」にして、振り替えるかどうかを後で決める
  holdForReassignment?: boolean;
  // 理由（依頼主都合／自社都合）を選んだ解除か。調整中のシフトで自社都合を見分けるのに使う
  reasonGiven?: boolean;
  // キャンセルのメモ（請求書・給料明細を作る画面の「この月のキャンセル」に出る）
  note?: string | null;
}) {
  const note = params.note?.trim() ? params.note.trim().slice(0, 500) : undefined;
  return prisma.$transaction(async (tx) => {
    const shift = await tx.shift.findUniqueOrThrow({ where: { id: params.shiftId } });

    if (shift.companyId !== params.actorCompanyId) {
      throw new Error("forbidden");
    }
    if (shift.status !== "CONFIRMED" && shift.status !== "ON_HOLD") {
      throw new Error("shift_not_active");
    }
    if (isPastDate(shift.date)) {
      throw new Error("shift_in_past");
    }

    // 出勤の報告が出ているシフトを解除すると、給料とキャンセルの両方に残ってしまう
    const worked = await tx.workReport.findFirst({
      where: { shiftId: shift.id, ...WORK_STARTED_REPORT },
      select: { submittedAt: true },
    });
    if (worked?.submittedAt) throw new Error("report_submitted");
    // 勤務中に解除すると、本人が「勤務終了」を押せず報告もできなくなる
    if (worked && shift.status === "CONFIRMED") throw new Error("already_clocked_in");

    // 調整中のシフト — 依頼主の取り消し時点で枠の解放やキャンセル料の記録は済んで
    // いる。依頼主都合ならキャンセル料を直して休みにする（holdなら調整中のまま）。
    // 自社都合を選んだら依頼主取消の記録を自社都合（キャンセル料なし）に変えて休みにする。
    if (shift.status === "ON_HOLD") {
      const ownReason = params.clientCancellationFee === undefined && params.reasonGiven;
      if (ownReason) {
        await tx.shiftCancellation.updateMany({
          where: { shiftId: shift.id },
          data: { source: "AGENCY_OWN", feeAmount: 0, ruleBlocked: false, feeReviewPending: false, cancelledByCompanyId: params.actorCompanyId, cancelledByUserId: params.actorUserId, ...(note ? { note } : {}) },
        });
      } else if (params.clientCancellationFee !== undefined) {
        await tx.shiftCancellation.updateMany({
          where: { shiftId: shift.id },
          // キャンセル料は目安として残し、請求書を作る時に「請求書に入れる」で決める
          data: { feeAmount: Math.max(0, Math.round(params.clientCancellationFee)), feeReviewPending: true, ...(note ? { note } : {}) },
        });
      }
      if (!ownReason && params.holdForReassignment) return shift;
      return tx.shift.update({ where: { id: shift.id }, data: { status: "CANCELLED" } });
    }

    if (params.clientCancellationFee !== undefined && shift.source !== "CLIENT") {
      throw new Error("not_client_shift");
    }
    // 自社都合の解除も（キャンセル料0で）記録し、変更履歴に理由を出せるようにする
    await tx.shiftCancellation.create({
      data: {
        shiftId: shift.id,
        cancelledByCompanyId: params.actorCompanyId,
        cancelledByUserId: params.actorUserId,
        source: params.clientCancellationFee !== undefined ? "CLIENT_REPORTED" : "AGENCY_OWN",
        // 依頼主都合のキャンセル料は目安（規定から出した額）。請求書を作る時に「請求書に入れる」で決める
        feeAmount: Math.max(0, Math.round(params.clientCancellationFee ?? 0)),
        feeReviewPending: params.clientCancellationFee !== undefined,
        note,
      },
    });

    const updated = await tx.shift.update({
      where: { id: shift.id },
      data: { status: params.holdForReassignment ? "ON_HOLD" : "CANCELLED" },
    });

    if (shift.publicRecruitmentId) {
      const entry = await tx.recruitmentEntry.findFirst({ where: { resultingShiftId: shift.id } });
      if (entry) {
        await tx.recruitmentEntry.update({ where: { id: entry.id }, data: { status: "REJECTED" } });
      }
    }

    const matchedRequest = await tx.shiftRequest.findFirst({ where: { matchedShiftId: shift.id } });
    if (matchedRequest) {
      await tx.shiftRequest.update({
        where: { id: matchedRequest.id },
        data: { status: "PENDING", matchedShiftId: null },
      });
    }

    return updated;
  });
}

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

// 派遣会社（別会社）が、companyIdの会社（依頼主）の現場に入れたシフトかどうか。
// 依頼主のカレンダーにも出し、依頼主が出勤時間を入力・変更できる対象。
export function isClientSiteShiftOf(
  shift: { companyId: string; source: string; companyRelationship: { clientCompanyId: string | null } | null },
  companyId: string,
) {
  return shift.companyId !== companyId && shift.source === "CLIENT" && shift.companyRelationship?.clientCompanyId === companyId;
}

// 作成済みシフトの出勤時間を入力・変更する（「時間未定」で作ったシフトに、
// 前日などに決まったスタート時間を入れる用途が主）。重複は作成時と同じく
// 警告扱いで、確認のうえ続行できる（作成時と違い、重なる側のシフトは
// 置き換えずにそのまま残す）。業務報告が出た後・日付が過ぎた後は変えない
// （実績側で直す）。
export async function updateShiftTime(params: {
  shiftId: string;
  actorCompanyId: string;
  startTime: string | null;
  endTime: string | null;
  isAllDay: boolean;
  isUndecided: boolean;
  confirmedDespiteConflict?: boolean;
}) {
  const timed = !params.isAllDay && !params.isUndecided;
  if (params.isAllDay && params.isUndecided) throw new Error("invalid_time");
  if (timed && !(params.startTime && TIME_PATTERN.test(params.startTime) && params.endTime && TIME_PATTERN.test(params.endTime))) {
    throw new Error("invalid_time");
  }
  const startTime = timed ? params.startTime : null;
  const endTime = timed ? params.endTime : null;

  return prisma.$transaction(async (tx) => {
    const shift = await tx.shift.findUniqueOrThrow({
      where: { id: params.shiftId },
      include: { workReport: true, companyRelationship: true },
    });
    // 自社名義のシフトか、派遣会社が自社（依頼主）の現場に入れたシフトなら変えられる
    // （スタート時間を決めるのは現場の依頼主側のことが多いため）
    const editedByClient = isClientSiteShiftOf(shift, params.actorCompanyId);
    if (shift.companyId !== params.actorCompanyId && !editedByClient) throw new Error("forbidden");
    if (shift.status !== "CONFIRMED") throw new Error("shift_not_active");
    if (isPastDate(shift.date)) throw new Error("shift_in_past");
    if (shift.workReport?.submittedAt) throw new Error("report_submitted");

    if (
      shift.startTime === startTime &&
      shift.endTime === endTime &&
      shift.isAllDay === params.isAllDay &&
      shift.isUndecided === params.isUndecided
    ) {
      return { status: "unchanged" as const, shift, editedByClient };
    }

    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${shift.staffUserId} || ':' || ${shift.date.toISOString()}))`;
    if (!params.confirmedDespiteConflict) {
      const conflicts = await findConflictingShifts(tx, {
        staffUserId: shift.staffUserId,
        date: shift.date,
        startTime,
        endTime,
        isAllDay: params.isAllDay,
        isUndecided: params.isUndecided,
        excludeShiftId: shift.id,
      });
      if (conflicts.length > 0) return { status: "conflict" as const, conflicts };
    }

    const updated = await tx.shift.update({
      where: { id: shift.id },
      data: {
        startTime,
        endTime,
        isAllDay: params.isAllDay,
        isUndecided: params.isUndecided,
        // 時間が決まったら、その時間に合わせて開始前のリマインドを送り直せるようにする
        // （未定・終日に戻した場合は、変更の通知で知らせるので朝のリマインドは送り直さない）
        ...(timed ? { reminderSentAt: null } : {}),
      },
    });
    return { status: "updated" as const, shift: updated, previous: shift, editedByClient };
  });
}
