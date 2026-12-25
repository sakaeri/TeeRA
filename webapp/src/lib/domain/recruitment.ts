import "server-only";
import { prisma } from "@/lib/prisma";
import { listRecruitmentCancelImpacts } from "@/lib/domain/cancellation";
import { postLedgerEntry } from "@/lib/domain/wallet";
import {
  releaseHeldShiftsOnReassign,
  autoResolveMatchingWorkRequest,
  findConflictingShifts,
  findPendingOffRequest,
  isPastDate,
  supersedeOverriddenShifts,
  WORK_STARTED_REPORT,
  timeRangesOverlap,
} from "@/lib/domain/shifts";
import { todayJst } from "@/lib/date";
import type { WageType } from "@/generated/prisma/enums";
import type { Prisma } from "@/generated/prisma/client";

type Tx = Prisma.TransactionClient;

const PER_ENTRY_TEE_COST = 10;

// 公開募集(visibility=PUBLIC)化した時点で capacity × perEntryTeeCost が
// company残高からロックされる — NOT charged per entry (that model was
// superseded mid-design; 開発指示書 §2.1 and the final prototype code are
// authoritative here, not CLAUDE.md's stale "実装済み" note). オーダー
// (visibility=ORDER) の間は無課金 — 掲載も人数変更も停止/削除もTeeを動かさない。
export async function affordableMaxEntries(companyId: string) {
  const company = await prisma.company.findUniqueOrThrow({ where: { id: companyId } });
  return Math.floor(company.teeBalance / PER_ENTRY_TEE_COST);
}

// 常にオーダー(visibility=ORDER)として作成する — 時給等の公開募集専用項目は
// 一切受け取らない。自社スタッフ・配属済み派遣スタッフの賃金は既存の契約/
// 賃金テーブル側で決まるため、募集側では持たない。dates.length > 1のときは
// 同じ内容のオーダーを日付の数だけ独立して作成する（確定人数・削除・公開
// 切り替えはそれぞれ完全に別）。
export async function createPublicRecruitment(params: {
  companyId: string;
  teamId?: string;
  title: string;
  jobDescription?: string;
  note?: string;
  dates: Date[];
  startTime?: string;
  endTime?: string;
  isUndecided: boolean;
  maxEntries: number;
  // 日付ごとの募集人数（"YYYY-MM-DD" → 人数）。無い日は maxEntries
  maxEntriesByDate?: Record<string, number>;
  createdByUserId: string;
  // 依頼主の代わりに出すオーダーの依頼主（現場）。自社が派遣会社として持っている依頼主だけ選べる
  companyRelationshipId?: string;
}) {
  if (params.companyRelationshipId) {
    const rel = await prisma.companyRelationship.findUnique({ where: { id: params.companyRelationshipId } });
    if (!rel || rel.agencyCompanyId !== params.companyId || rel.status !== "ACTIVE") throw new Error("forbidden");
  }
  return prisma.$transaction(
    params.dates.map((date) =>
      prisma.publicRecruitment.create({
        data: {
          companyId: params.companyId,
          teamId: params.teamId,
          companyRelationshipId: params.companyRelationshipId,
          title: params.title,
          jobDescription: params.jobDescription,
          note: params.note,
          date,
          startTime: params.isUndecided ? undefined : params.startTime,
          endTime: params.isUndecided ? undefined : params.endTime,
          isUndecided: params.isUndecided,
          maxEntries: Math.max(1, Math.round(params.maxEntriesByDate?.[date.toISOString().slice(0, 10)] ?? params.maxEntries)),
          perEntryTeeCost: PER_ENTRY_TEE_COST,
          lockedTee: 0,
          status: "PUBLISHED",
          visibility: "ORDER",
          publishedAt: new Date(),
        },
      }),
    ),
  );
}

// オーダーのままでは応募が足りない場合の、片道の切り替え操作。この時点で
// 初めて時給/日給・応募条件・持ち物・集合場所を確定し、残り枠(上限−確定済み
// 人数)分のTeeをロックする（開発指示書 §2.1 と同じ考え方）。
export async function openRecruitmentToPublic(params: {
  recruitmentId: string;
  hourlyWage: number;
  wageType: WageType;
  extraItems: { label: string; value: string }[];
  updatedByUserId: string;
}) {
  return prisma.$transaction(async (tx) => {
    const recruitment = await tx.publicRecruitment.findUniqueOrThrow({ where: { id: params.recruitmentId } });
    if (recruitment.visibility === "PUBLIC") {
      throw new Error("already_public");
    }
    if (recruitment.status !== "PUBLISHED") {
      throw new Error("recruitment_not_open");
    }
    if (isPastDate(recruitment.date)) {
      throw new Error("recruitment_in_past");
    }

    const filledCount = await tx.recruitmentEntry.count({
      where: { publicRecruitmentId: recruitment.id, status: { not: "REJECTED" } },
    });
    const lockedTee = Math.max(recruitment.maxEntries - filledCount, 0) * recruitment.perEntryTeeCost;

    if (lockedTee > 0) {
      await postLedgerEntry(tx, {
        companyId: recruitment.companyId,
        type: "LOCK_RECRUITMENT",
        amount: -lockedTee,
        publicRecruitmentId: recruitment.id,
        createdByUserId: params.updatedByUserId,
      });
    }

    return tx.publicRecruitment.update({
      where: { id: recruitment.id },
      data: {
        visibility: "PUBLIC",
        publicOpenedAt: new Date(),
        hourlyWage: params.hourlyWage,
        wageType: params.wageType,
        extraItems: params.extraItems,
        lockedTee: recruitment.lockedTee + lockedTee,
      },
    });
  });
}

// 公開募集の内容だけ先に用意しておく（visibility=ORDERのまま、Teeも動かさ
// ない）。まだ公開する準備ができていない段階で、時給や応募条件などを下書き
// 保存しておき、あとで実際に開始するときはopenRecruitmentToPublicを呼ぶ。
// PUBLIC化した後は編集不可（開始前に確定させる運用）なのでORDERの間しか
// 呼べない。
export async function saveRecruitmentPublicDraft(params: {
  recruitmentId: string;
  hourlyWage?: number;
  wageType?: WageType;
  extraItems: { label: string; value: string }[];
}) {
  const recruitment = await prisma.publicRecruitment.findUniqueOrThrow({ where: { id: params.recruitmentId } });
  if (recruitment.visibility === "PUBLIC") {
    throw new Error("already_public");
  }

  return prisma.publicRecruitment.update({
    where: { id: recruitment.id },
    data: {
      hourlyWage: params.hourlyWage,
      wageType: params.wageType,
      extraItems: params.extraItems,
    },
  });
}

// Changing 人数上限 on an existing listing: lock the increment, or refund the
// unused portion of a decrement. Editing existing content otherwise never
// re-charges (開発指示書 §2.1). オーダー(visibility=ORDER)はそもそも無課金
// なので、Teeの授受はvisibility=PUBLICのときだけ発生する。
export async function updateMaxEntries(params: {
  recruitmentId: string;
  newMaxEntries: number;
  updatedByUserId?: string;
}) {
  return prisma.$transaction(async (tx) => {
    const recruitment = await tx.publicRecruitment.findUniqueOrThrow({
      where: { id: params.recruitmentId },
    });

    const filledCount = await tx.recruitmentEntry.count({
      where: { publicRecruitmentId: recruitment.id, status: { not: "REJECTED" } },
    });
    const newMaxEntries = Math.max(params.newMaxEntries, filledCount);

    // 日付が過ぎた募集でも、枠を減らして未使用分のロック済みTeeを返金する
    // 方向の変更（締め切り後の精算）だけは引き続き許可する — 確定済みの
    // シフト・実績には一切触れないので安全。新たに枠を増やす方向だけ、
    // もう埋まりようがないので引き続き禁止する。
    if (newMaxEntries > recruitment.maxEntries && isPastDate(recruitment.date)) {
      throw new Error("recruitment_in_past");
    }

    if (recruitment.visibility === "ORDER") {
      return tx.publicRecruitment.update({
        where: { id: recruitment.id },
        data: { maxEntries: newMaxEntries },
      });
    }

    const newLockedTee = newMaxEntries * recruitment.perEntryTeeCost;
    const delta = newLockedTee - recruitment.lockedTee; // positive = need to lock more

    if (delta > 0) {
      await postLedgerEntry(tx, {
        companyId: recruitment.companyId,
        type: "LOCK_RECRUITMENT",
        amount: -delta,
        publicRecruitmentId: recruitment.id,
        createdByUserId: params.updatedByUserId,
      });
    } else if (delta < 0) {
      await postLedgerEntry(tx, {
        companyId: recruitment.companyId,
        type: "UNLOCK_REFUND_RECRUITMENT",
        amount: -delta, // delta negative -> amount positive (refund)
        publicRecruitmentId: recruitment.id,
        createdByUserId: params.updatedByUserId,
      });
    }

    return tx.publicRecruitment.update({
      where: { id: recruitment.id },
      data: { maxEntries: newMaxEntries, lockedTee: newLockedTee },
    });
  });
}

// 日付が過ぎても掲載中(PUBLISHED)のまま埋まらなかった枠は、会社側が
// 「編集」から手動で人数上限を減らさない限りTeeがロックされたままになる
// —が、これを毎回手動でやらせるのは手間なので、カレンダー画面を開いた
// タイミングで裏側で自動精算する（updateMaxEntriesと同じ「減らす方向だけ
// 安全」のロジックをそのまま使い、埋まった数まで自動で下げてTeeを返金）。
// システム起因の変更なのでupdatedByUserIdは付けない。
export async function settlePastRecruitments(companyId: string) {
  const stale = await prisma.publicRecruitment.findMany({
    where: { companyId, status: "PUBLISHED", visibility: "PUBLIC", date: { lt: new Date(`${todayJst()}T00:00:00.000Z`) } },
    select: { id: true, maxEntries: true },
  });
  for (const r of stale) {
    const filledCount = await prisma.recruitmentEntry.count({
      where: { publicRecruitmentId: r.id, status: { not: "REJECTED" } },
    });
    if (filledCount < r.maxEntries) {
      await updateMaxEntries({ recruitmentId: r.id, newMaxEntries: filledCount });
    }
  }
}

// 締め切る: 埋まった／いらなくなったオーダーの、まだ決まっていない枠の募集をやめる。
// 決まっている人（エントリー・シフト）には一切触れない。
// - 1人以上決まっていれば、人数上限を決まった人数まで下げる（満員の表示になり、応募が来なくなる）
// - まだ誰も決まっていなければ、上限を0にして STOPPED にする（カレンダー・スタッフの一覧から消える）
// 公開募集でロックしていたTeeは、updateMaxEntries と同じ流れで未使用分が返金される。
export async function closeRecruitment(params: { recruitmentId: string; updatedByUserId?: string }) {
  const recruitment = await prisma.publicRecruitment.findUniqueOrThrow({ where: { id: params.recruitmentId } });
  if (recruitment.status !== "PUBLISHED") return { closed: false as const };
  const filledCount = await prisma.recruitmentEntry.count({
    where: { publicRecruitmentId: recruitment.id, status: { not: "REJECTED" } },
  });
  if (filledCount >= recruitment.maxEntries) return { closed: false as const };
  await updateMaxEntries({ recruitmentId: recruitment.id, newMaxEntries: filledCount, updatedByUserId: params.updatedByUserId });
  if (filledCount === 0) {
    await prisma.publicRecruitment.update({ where: { id: recruitment.id }, data: { status: "STOPPED" } });
  }
  return { closed: true as const };
}

// 削除: 間違えた/重複した募集を消す操作。停止(一時中断からの再開)は使い道が
// ないため廃止 — 人数を絞りたいだけなら人数上限を減らせば足りる。
// 既にエントリー済みの人がいれば、そのRecruitmentEntryとresultingShiftも
// まとめて取り消す — 募集を消したのにシフトだけ生き残る状態を防ぐ(呼び出し
// 側で「◯名エントリーしています」の確認を必ず挟む)。確定分も含めて全員の
// 枠が無効になるので、現在ロック中のTee(recruitment.lockedTee)は全額返金
// する(「未使用分だけ」ではない — 確定していた枠も削除で無効になるため)。
// オーダーはそもそもロックが無いので返金も発生しない。
// 派遣元（別会社）のスタッフが入っている場合も、削除は止めない。派遣元が依頼主×業務内容
// ごとに設定したキャンセル規定で判定した結果を「依頼主取消」としてShiftCancellationに記録し、
// 派遣元が請求のメモとして使う（キャンセル料はその月の請求書に明細として載る。規定で
// 「キャンセル不可」だった分は ruleBlocked として残す）。
export async function deleteRecruitment(params: { recruitmentId: string; updatedByUserId: string }) {
  return prisma.$transaction(async (tx) => {
    const recruitment = await tx.publicRecruitment.findUniqueOrThrow({
      where: { id: params.recruitmentId },
    });
    if (isPastDate(recruitment.date)) {
      throw new Error("recruitment_in_past");
    }

    // 出勤の報告が出ている勤務があれば消さない（給料には残るのに、依頼主への請求から外れてしまう。解除と同じ）
    const entered = await tx.recruitmentEntry.findMany({
      where: { publicRecruitmentId: recruitment.id, status: { not: "REJECTED" }, resultingShiftId: { not: null } },
      select: { resultingShiftId: true },
    });
    const enteredShiftIds = entered.map((e) => e.resultingShiftId!);
    const worked = await tx.workReport.findFirst({
      where: { shiftId: { in: enteredShiftIds }, shift: { status: "CONFIRMED" }, ...WORK_STARTED_REPORT },
      orderBy: { submittedAt: { sort: "asc", nulls: "last" } },
      select: { submittedAt: true },
    });
    if (worked) throw new Error(worked.submittedAt ? "report_submitted" : "already_clocked_in");
    // 自社のスタッフのシフト（なくなったことを本人に知らせる）
    const releasedOwnShifts = await tx.shift.findMany({
      where: { id: { in: enteredShiftIds }, status: "CONFIRMED", companyId: recruitment.companyId },
      select: {
        staffUserId: true,
        companyId: true,
        date: true,
        companyRelationship: { select: { proxyName: true, clientCompany: { select: { name: true } } } },
      },
    });

    const impacts = await listRecruitmentCancelImpacts(tx, recruitment.id);
    for (const impact of impacts) {
      await tx.shiftCancellation.create({
        data: {
          shiftId: impact.shiftId,
          cancelledByCompanyId: recruitment.companyId,
          cancelledByUserId: params.updatedByUserId,
          feeAmount: impact.evaluation.kind === "fee" ? impact.evaluation.amount : 0,
          ruleBlocked: impact.evaluation.kind === "blocked",
          // キャンセル料は目安。派遣元が請求書を作る時に「請求書に入れる」で決める
          feeReviewPending: true,
        },
      });
      // 「調整中」の扱いのシフトは取り消さずに保留し、派遣元が振り替えるか
      // 休みにするかを決める（下の取り消し処理はCONFIRMEDだけが対象なので触れない）
      if (impact.staffHandling === "HOLD") {
        await tx.shift.update({ where: { id: impact.shiftId }, data: { status: "ON_HOLD" } });
      }
    }

    const activeEntries = await tx.recruitmentEntry.findMany({
      where: { publicRecruitmentId: recruitment.id, status: { not: "REJECTED" } },
    });
    for (const entry of activeEntries) {
      if (entry.resultingShiftId) {
        await tx.shift.updateMany({
          where: { id: entry.resultingShiftId, status: "CONFIRMED" },
          data: { status: "CANCELLED" },
        });
      }
      await tx.recruitmentEntry.update({ where: { id: entry.id }, data: { status: "REJECTED" } });
    }

    if (recruitment.visibility === "ORDER") {
      await tx.publicRecruitment.update({
        where: { id: recruitment.id },
        data: { status: "DELETED" },
      });
      return { recruitment, cancelledAgencyShifts: impacts, releasedOwnShifts };
    }

    if (recruitment.lockedTee > 0) {
      await postLedgerEntry(tx, {
        companyId: recruitment.companyId,
        type: "UNLOCK_REFUND_RECRUITMENT",
        amount: recruitment.lockedTee,
        publicRecruitmentId: recruitment.id,
        createdByUserId: params.updatedByUserId,
      });
    }

    await tx.publicRecruitment.update({
      where: { id: recruitment.id },
      data: { status: "DELETED", lockedTee: 0 },
    });
    return { recruitment, cancelledAgencyShifts: impacts, releasedOwnShifts };
  });
}

export async function listPublicRecruitments(params: { companyId: string; teamId?: string }) {
  return prisma.publicRecruitment.findMany({
    where: {
      companyId: params.companyId,
      teamId: params.teamId,
      status: "PUBLISHED",
    },
    include: {
      entries: true,
      announcements: { orderBy: { createdAt: "asc" } },
      // 依頼主の代わりに出したオーダーは、どの依頼主の分かを出す
      companyRelationship: { select: { proxyName: true, clientCompany: { select: { name: true } } } },
    },
    orderBy: { date: "asc" },
  });
}

// 依頼主名簿 (companies where companyId is the agencyCompanyId) — the set of
// companies whose orders/recruitment postings this company is entitled to
// see and assign its own staff into. The reverse direction (派遣会社名簿,
// clientCompanyId = companyId) intentionally has no visibility into this
// company's own postings.
async function visibleClientCompanyIds(companyId: string) {
  const rels = await prisma.companyRelationship.findMany({
    where: { agencyCompanyId: companyId, clientCompanyId: { not: null }, status: "ACTIVE" },
    select: { clientCompanyId: true },
  });
  return rels.map((r) => r.clientCompanyId).filter((id): id is string => id !== null);
}

// 依頼主オーダー: PUBLISHED recruitment postings from companies in this
// company's 依頼主名簿 (i.e. companies this company dispatches staff to).
// 削除されたオーダー（自社のものと、取引のある依頼主のもの）。カレンダーの日別詳細に
// 履歴として残すため。削除した日時は削除時に更新されるupdatedAtを使う。
export async function listDeletedOrdersForMonth(params: { companyId: string; year: number; month: number }) {
  const clientCompanyIds = await visibleClientCompanyIds(params.companyId);
  const start = new Date(Date.UTC(params.year, params.month - 1, 1));
  const end = new Date(Date.UTC(params.year, params.month, 1));
  return prisma.publicRecruitment.findMany({
    where: {
      status: "DELETED",
      date: { gte: start, lt: end },
      companyId: { in: [params.companyId, ...clientCompanyIds] },
    },
    include: { company: { select: { name: true } } },
    orderBy: [{ date: "asc" }, { startTime: "asc" }],
  });
}

export async function listClientRecruitments(companyId: string) {
  const clientCompanyIds = await visibleClientCompanyIds(companyId);
  if (clientCompanyIds.length === 0) return [];

  return prisma.publicRecruitment.findMany({
    where: { companyId: { in: clientCompanyIds }, status: "PUBLISHED" },
    include: { entries: true, company: true, announcements: { orderBy: { createdAt: "asc" } } },
    orderBy: { date: "asc" },
  });
}

// 配属記録 — このスタッフが、この会社(clientCompanyId)への配属記録を
// 持っている派遣関係のclientCompanyId一覧（companyIdはそのスタッフの
// 所属会社＝派遣元）。
// 自社（派遣会社）の依頼主のうち、このスタッフが配属されているもの（仮アカウントの依頼主も含む）
async function placedRelationshipIds(companyId: string, staffUserId: string) {
  const placements = await prisma.staffPlacement.findMany({
    where: {
      staffUserId,
      active: true,
      companyRelationship: { agencyCompanyId: companyId, status: "ACTIVE" },
    },
    select: { companyRelationshipId: true },
  });
  return new Set(placements.map((p) => p.companyRelationshipId));
}

// その会社との契約が全部「終了」になっている人（退職など）。契約書をまだ作っていない人・同意待ちの人は含まない
async function hasOnlyEndedContracts(client: Tx | typeof prisma, companyId: string, staffUserId: string) {
  const contracts = await client.staffContract.findMany({ where: { staffUserId, template: { companyId } }, select: { status: true } });
  return contracts.length > 0 && contracts.every((c) => c.status === "ENDED");
}

async function placedClientCompanyIds(companyId: string, staffUserId: string) {
  const placements = await prisma.staffPlacement.findMany({
    where: {
      staffUserId,
      active: true,
      companyRelationship: { agencyCompanyId: companyId, status: "ACTIVE" },
    },
    select: { companyRelationship: { select: { clientCompanyId: true } } },
  });
  return placements.map((p) => p.companyRelationship.clientCompanyId).filter((id): id is string => id !== null);
}

// スタッフに見える募集: ①自社の投稿（visibilityを問わず常に見える）、
// ②依頼主名簿にある派遣先のうち、自分が配属記録を持つ会社のオーダー、
// ③visibility=PUBLICの募集（TeeRA全体に公開されるため会社の関係を問わない）。
// isAffiliated: 自社/配属先の投稿かどうか。時給・募集の詳細（応募条件等）は
// 所属していない相手向けの情報のため、既に所属関係のあるスタッフには
// 呼び出し側（呼び出し元コンポーネント）で伏せて表示する。
export async function listOpenRecruitmentsForStaff(params: { companyId: string; staffUserId: string }) {
  if (await hasOnlyEndedContracts(prisma, params.companyId, params.staffUserId)) return [];
  const [clientCompanyIds, placedRelIds] = await Promise.all([
    placedClientCompanyIds(params.companyId, params.staffUserId),
    placedRelationshipIds(params.companyId, params.staffUserId),
  ]);
  const affiliatedCompanyIds = new Set([params.companyId, ...clientCompanyIds]);

  const recruitments = await prisma.publicRecruitment.findMany({
    where: {
      status: "PUBLISHED",
      // 日付を過ぎたものは「応募する」を押しても失敗するだけなので、
      // 一覧から除外する（過去分がそのまま出ていた設計漏れ）。
      date: { gte: new Date(`${todayJst()}T00:00:00.000Z`) },
      // 公開募集（所属していない人への公開）はやめたので、他社の公開募集は出さない
      // （自社スタッフを他社で働かせる窓口にならないように）。自社と配属先のオーダーだけ。
      OR: [
        { companyId: params.companyId },
        { companyId: { in: clientCompanyIds }, visibility: "ORDER" },
      ],
    },
    include: {
      entries: true,
      company: true,
      announcements: { orderBy: { createdAt: "asc" } },
      // 依頼主の代わりに出したオーダーなら、勤務先（依頼主）の名前を出す
      companyRelationship: { select: { proxyName: true, clientCompany: { select: { name: true } } } },
    },
    orderBy: { date: "asc" },
  });

  // 確定シフトと時間が重なる募集は、応募しても実行不可能なだけの雑音に
  // なるため一覧から除外する（会社IDに関わらず、この人の確定シフト
  // 全部が対象 — 自社/配属先どちらの確定シフトとぶつかっても同じく
  // 応募できないため）。
  const confirmedShifts = await prisma.shift.findMany({
    where: {
      staffUserId: params.staffUserId,
      status: "CONFIRMED",
      date: { gte: new Date(`${todayJst()}T00:00:00.000Z`) },
    },
    select: { date: true, startTime: true, endTime: true, isAllDay: true, isUndecided: true },
  });
  const shiftsByDate = new Map<string, typeof confirmedShifts>();
  for (const s of confirmedShifts) {
    const key = s.date.toISOString().slice(0, 10);
    if (!shiftsByDate.has(key)) shiftsByDate.set(key, []);
    shiftsByDate.get(key)!.push(s);
  }

  return recruitments
    // 依頼主（仮アカウント）の代わりに会社が出したオーダーは、その依頼主に配属されているスタッフにだけ出す
    // （自社の募集と同じ扱いにすると、配属されていない現場のオーダーまで全員に見えてしまう）
    .filter((r) => !(r.companyId === params.companyId && r.companyRelationshipId && !placedRelIds.has(r.companyRelationshipId)))
    .map((r) => ({ ...r, isAffiliated: affiliatedCompanyIds.has(r.companyId) }))
    .filter((r) => {
      const sameDayShifts = shiftsByDate.get(r.date.toISOString().slice(0, 10)) ?? [];
      return !sameDayShifts.some((s) =>
        timeRangesOverlap(
          { startTime: r.startTime, endTime: r.endTime, isAllDay: false, isUndecided: r.isUndecided },
          s,
        ),
      );
    });
}

// 自社所属、または（アクティブな取引先関係経由の）配属記録がある＝普段から
// 仕事を頼める関係にあるスタッフかどうか。非公開募集(ORDER)の応募資格判定
// と、公開募集(PUBLIC)のTee課金要否判定（isStaffEligibleForRecruitmentの
// PUBLIC分岐、およびapplyToRecruitment/assignStaffToRecruitmentでの返金
// 判定）の両方で使う共通の土台。
async function isStaffAlreadyKnownToCompany(companyId: string, staffUserId: string) {
  const ownMembership = await prisma.companyMembership.findUnique({
    where: { userId_companyId: { userId: staffUserId, companyId } },
  });
  if (ownMembership) return true;

  const placement = await prisma.staffPlacement.findFirst({
    where: {
      staffUserId,
      active: true,
      companyRelationship: { clientCompanyId: companyId, status: "ACTIVE" },
    },
  });
  return !!placement;
}

// スタッフの応募/管理者アサインの対象になれるか: 自社所属、配属記録あり、
// または募集自体がvisibility=PUBLIC（誰でも応募可）のいずれか。
// 募集を出した会社（依頼主）の所属ではなく、派遣会社からの配属で応募する場合の
// その派遣関係（依頼主の所属スタッフなら null — 今まで通り依頼主のシフトにする）
async function findAgencyPlacementForApply(tx: Tx, recruitmentCompanyId: string, staffUserId: string) {
  const ownMembership = await tx.companyMembership.findUnique({
    where: { userId_companyId: { userId: staffUserId, companyId: recruitmentCompanyId } },
  });
  if (ownMembership) return null;
  const placement = await tx.staffPlacement.findFirst({
    where: {
      staffUserId,
      active: true,
      companyRelationship: { clientCompanyId: recruitmentCompanyId, status: "ACTIVE" },
    },
    include: { companyRelationship: true },
    orderBy: { createdAt: "asc" },
  });
  const agencyCompanyId = placement?.companyRelationship.agencyCompanyId;
  if (!placement || !agencyCompanyId) return null;
  // 派遣会社にも所属していること（配属は派遣会社の所属スタッフに付くもの）
  const agencyMembership = await tx.companyMembership.findUnique({
    where: { userId_companyId: { userId: staffUserId, companyId: agencyCompanyId } },
  });
  return agencyMembership ? { id: placement.companyRelationship.id, agencyCompanyId } : null;
}

async function isStaffEligibleForRecruitment(params: {
  recruitmentCompanyId: string;
  recruitmentVisibility: "ORDER" | "PUBLIC";
  staffUserId: string;
}) {
  void params.recruitmentVisibility;
  // 公開募集はやめたので、公開中のまま残っている募集でも所属していない人はエントリーできない
  return isStaffAlreadyKnownToCompany(params.recruitmentCompanyId, params.staffUserId);
}

// Admin-initiated assignment (as opposed to applyToRecruitment's staff
// self-service) — lets a company assign one of its own staff into a
// PUBLISHED recruitment, either its own or one posted by a company in its
// 依頼主名簿. Cross-company assignment produces a CLIENT-source shift on the
// assigning company's own calendar (billable, same as a manually assigned
// client shift); same-company assignment produces an INHOUSE shift exactly
// like a self-applied entry would. Unlike self-apply, this runs the same
// overlap conflict check as a manual シフトを作成 assign — an admin picking a
// shift FOR someone else needs the same double-booking guard, and a
// two-phase confirm (conflicts -> explicit overrideShiftId) as the caller.
// No 配属 eligibility gate here (unlike applyToRecruitment) — an admin can
// freely assign any of their own staff regardless of visibility/配属状態.
// 派遣会社が能動的にアサインする操作なので、シフト作成でのアサインと同じく
// 配属記録(StaffPlacement)を自動登録する — 以後そのスタッフは同じ依頼主の
// 非公開募集(オーダー)にも自己応募できるようになる。
// (publicRecruitmentId, staffUserId)は@@uniqueなので、一度アサイン/応募して
// 後からシフトを解除（=REJECTEDへ）した相手を再び追加しようとすると、素朴に
// createするだけではDBのユニーク制約違反になってしまう（解除済みでも行自体は
// 残っているため）。REJECTEDの古い行が見つかった場合はそれをCONFIRMEDへ
// 巻き戻して再利用し、無ければ新規作成する。
async function upsertRecruitmentEntry(tx: Tx, publicRecruitmentId: string, staffUserId: string) {
  const existing = await tx.recruitmentEntry.findUnique({
    where: { publicRecruitmentId_staffUserId: { publicRecruitmentId, staffUserId } },
  });
  if (existing && existing.status === "REJECTED") {
    return tx.recruitmentEntry.update({
      where: { id: existing.id },
      data: { status: "CONFIRMED", confirmedAt: new Date(), resultingShiftId: null },
    });
  }
  return tx.recruitmentEntry.create({
    data: { publicRecruitmentId, staffUserId, status: "CONFIRMED", confirmedAt: new Date() },
  });
}

export async function assignStaffToRecruitment(params: {
  recruitmentId: string;
  staffUserId: string;
  assignerCompanyId: string;
  assignedByUserId: string;
  overrideShiftIds?: string[];
  confirmedDespiteOffRequest?: boolean; // set when the caller has already confirmed assigning despite a pending 休み希望
}) {
  const recruitment = await prisma.publicRecruitment.findUniqueOrThrow({ where: { id: params.recruitmentId } });
  if (recruitment.status !== "PUBLISHED") {
    throw new Error("recruitment_not_open");
  }
  if (isPastDate(recruitment.date)) {
    throw new Error("recruitment_in_past");
  }

  const filledCount = await prisma.recruitmentEntry.count({
    where: { publicRecruitmentId: recruitment.id, status: { not: "REJECTED" } },
  });
  if (filledCount >= recruitment.maxEntries) {
    throw new Error("recruitment_full");
  }

  const staffMembership = await prisma.companyMembership.findUnique({
    where: { userId_companyId: { userId: params.staffUserId, companyId: params.assignerCompanyId } },
  });
  if (!staffMembership) {
    throw new Error("staff_not_in_company");
  }

  const isOwnCompany = params.assignerCompanyId === recruitment.companyId;
  // 自社のオーダーでも、依頼主の代わりに出したもの（companyRelationshipIdあり）は、その依頼主の現場のシフトにする
  let companyRelationshipId: string | undefined = isOwnCompany ? (recruitment.companyRelationshipId ?? undefined) : undefined;
  if (!isOwnCompany) {
    const rel = await prisma.companyRelationship.findFirst({
      where: { agencyCompanyId: params.assignerCompanyId, clientCompanyId: recruitment.companyId, status: "ACTIVE" },
    });
    if (!rel) throw new Error("forbidden");
    companyRelationshipId = rel.id;
  }

  // 配属記録（あれば）を新規作成するより前に判定する — このアサインで
  // 初めて配属されるのか、既につながりがあったのかで課金要否が変わるため。
  const alreadyKnown = await isStaffAlreadyKnownToCompany(recruitment.companyId, params.staffUserId);

  return prisma.$transaction(async (tx) => {
    // 同じスタッフ×日付への重複チェックと実際のシフト作成の間に別の
    // リクエストが割り込むと、両方とも「重複なし」を見たまま2件とも
    // 作成されてしまう(TOCTOU) — createAssignedShiftと同じ考え方の
    // アドバイザリロックで直列化してから再チェックする。
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${params.staffUserId} || ':' || ${recruitment.date.toISOString()}))`;

    if (!params.confirmedDespiteOffRequest) {
      const offRequest = await findPendingOffRequest(tx, params.staffUserId, recruitment.date);
      if (offRequest) {
        return { status: "off_request" as const, offRequest };
      }
    }

    const conflicts = await findConflictingShifts(tx, {
      staffUserId: params.staffUserId,
      date: recruitment.date,
      startTime: recruitment.startTime,
      endTime: recruitment.endTime,
      isAllDay: false,
      isUndecided: recruitment.isUndecided,
    });
    if (conflicts.length > 0 && !params.overrideShiftIds?.length) {
      return { status: "conflict" as const, conflicts };
    }

    // Row-lock the recruitment so two concurrent fills of the same slot
    // serialize instead of both reading a stale filledCount and overbooking
    // it — the second transaction blocks here until the first commits, then
    // re-reads the count fresh (booking-site "lock the slot" behavior).
    await tx.$queryRaw`SELECT id FROM "PublicRecruitment" WHERE id = ${recruitment.id} FOR UPDATE`;

    const freshFilledCount = await tx.recruitmentEntry.count({
      where: { publicRecruitmentId: recruitment.id, status: { not: "REJECTED" } },
    });
    if (freshFilledCount >= recruitment.maxEntries) {
      throw new Error("recruitment_full");
    }

    const entry = await upsertRecruitmentEntry(tx, recruitment.id, params.staffUserId);

    // 依頼主詳細＞単価タブで見つけて単価設定できるよう、業務内容の登録
    // （単価は付けない）も一緒に行っておく。
    if (companyRelationshipId) {
      const existingTaskName = await tx.companyPlacementRate.findFirst({
        where: { companyId: params.assignerCompanyId, companyRelationshipId, taskName: recruitment.title },
      });
      if (!existingTaskName) {
        await tx.companyPlacementRate.create({
          data: { companyId: params.assignerCompanyId, companyRelationshipId, taskName: recruitment.title },
        });
      }
    }

    const shift = await tx.shift.create({
      data: {
        companyId: params.assignerCompanyId,
        teamId: isOwnCompany ? recruitment.teamId : null,
        staffUserId: params.staffUserId,
        source: companyRelationshipId ? "CLIENT" : "INHOUSE",
        companyRelationshipId,
        // 依頼主の募集タイトルを業務内容として引き継ぐ — これが無いと、
        // このオーダー経由で確定したシフトは請求単価（依頼主詳細の業務内容
        // ×単価）を一意に決められず、常に単価未設定として扱われてしまう。
        taskName: companyRelationshipId ? recruitment.title : undefined,
        date: recruitment.date,
        startTime: recruitment.startTime,
        endTime: recruitment.endTime,
        isAllDay: false,
        isUndecided: recruitment.isUndecided,
        note: recruitment.title,
        createdVia: "PUBLIC_RECRUIT_ENTRY",
        createdByCompanyId: recruitment.companyId,
        publicRecruitmentId: recruitment.id,
      },
    });
    await releaseHeldShiftsOnReassign(tx, params.staffUserId, recruitment.date);

    await tx.recruitmentEntry.update({
      where: { id: entry.id },
      data: { resultingShiftId: shift.id },
    });

    await autoResolveMatchingWorkRequest(tx, {
      staffUserId: params.staffUserId,
      companyId: params.assignerCompanyId,
      date: recruitment.date,
      shiftId: shift.id,
    });

    await refundRecruitmentSlotIfAlreadyKnown(tx, recruitment, alreadyKnown, params.assignedByUserId);

    if (companyRelationshipId) {
      await tx.staffPlacement.upsert({
        where: { staffUserId_companyRelationshipId: { staffUserId: params.staffUserId, companyRelationshipId } },
        create: { staffUserId: params.staffUserId, companyRelationshipId },
        // 配属解除(active=false)されていても、能動的なアサインで再配属される
        update: { active: true, endedAt: null },
      });
    }

    await supersedeOverriddenShifts(tx, {
      overrideShiftIds: params.overrideShiftIds,
      companyId: params.assignerCompanyId,
      staffUserId: params.staffUserId,
      date: recruitment.date,
      newShiftId: shift.id,
      confirmedByUserId: params.assignedByUserId,
    });

    return { status: "created" as const, entry, shift };
  });
}

// スタッフの応募 — no billing event (capacity was already locked at listing
// time). 本人の確定シフトと時間が重なる募集には応募できない。visibility
// =ORDERの募集は、自社所属か配属記録を持つスタッフのみ応募できる（listで
// 見えていても、URL直叩き等でのすり抜けをサーバー側でも防ぐ）。
// 公開募集(PUBLIC)の1枠が、自社と元々つながりの無かったスタッフで埋まった
// ときだけTeeを消費したことにする — 既に自社所属・配属記録がある「普段から
// 仕事を頼める」スタッフで埋まった場合は、ロック済みのその1枠分をこの場で
// 即返金する（applyToRecruitment＝本人の応募、assignStaffToRecruitment＝
// 管理者による直接アサインの両方から呼ぶ）。alreadyKnownは呼び出し側で
// （配属記録などを新規作成するより前に）判定して渡す。
async function refundRecruitmentSlotIfAlreadyKnown(
  tx: Tx,
  recruitment: { id: string; companyId: string; visibility: "ORDER" | "PUBLIC"; lockedTee: number; perEntryTeeCost: number },
  alreadyKnown: boolean,
  refundedByUserId: string,
) {
  if (recruitment.visibility !== "PUBLIC" || recruitment.lockedTee <= 0 || !alreadyKnown) return;

  const refund = Math.min(recruitment.perEntryTeeCost, recruitment.lockedTee);
  await postLedgerEntry(tx, {
    companyId: recruitment.companyId,
    type: "UNLOCK_REFUND_RECRUITMENT",
    amount: refund,
    publicRecruitmentId: recruitment.id,
    createdByUserId: refundedByUserId,
  });
  await tx.publicRecruitment.update({
    where: { id: recruitment.id },
    data: { lockedTee: recruitment.lockedTee - refund },
  });
}

export async function applyToRecruitment(params: { recruitmentId: string; staffUserId: string }) {
  return prisma.$transaction(async (tx) => {
    const recruitment = await tx.publicRecruitment.findUniqueOrThrow({
      where: { id: params.recruitmentId },
    });
    if (recruitment.status !== "PUBLISHED") {
      throw new Error("recruitment_not_open");
    }
    if (isPastDate(recruitment.date)) {
      throw new Error("recruitment_in_past");
    }
    const eligible = await isStaffEligibleForRecruitment({
      recruitmentCompanyId: recruitment.companyId,
      recruitmentVisibility: recruitment.visibility,
      staffUserId: params.staffUserId,
    });
    if (!eligible) {
      throw new Error("not_eligible");
    }
    // 依頼主の代わりに出したオーダーは、その依頼主に配属されているスタッフだけが応募できる（一覧に出す条件と同じ）
    if (recruitment.companyRelationshipId) {
      const rel = await tx.companyRelationship.findUnique({ where: { id: recruitment.companyRelationshipId } });
      if (rel?.agencyCompanyId === recruitment.companyId) {
        const placement = await tx.staffPlacement.findFirst({
          where: { staffUserId: params.staffUserId, companyRelationshipId: recruitment.companyRelationshipId, active: true },
        });
        if (!placement) throw new Error("not_eligible");
      }
    }
    // 一覧では重なる募集を隠しているが、開いたままの古い画面から応募すると同じ時間に2つ入ってしまうので、ここでも確かめる
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${params.staffUserId} || ':' || ${recruitment.date.toISOString()}))`;
    const overlapping = await findConflictingShifts(tx, {
      staffUserId: params.staffUserId,
      date: recruitment.date,
      startTime: recruitment.startTime,
      endTime: recruitment.endTime,
      isAllDay: false,
      isUndecided: recruitment.isUndecided,
      bufferMinutes: 0,
    });
    if (overlapping.length > 0) throw new Error("shift_conflict");

    // 応募では新たに配属記録を作らないので、この時点で判定してよい。
    const alreadyKnown = await isStaffAlreadyKnownToCompany(recruitment.companyId, params.staffUserId);

    // Row-lock the recruitment so two staff applying at the same instant
    // serialize instead of both reading a stale filledCount and overbooking
    // the slot — see assignStaffToRecruitment for the same pattern.
    await tx.$queryRaw`SELECT id FROM "PublicRecruitment" WHERE id = ${recruitment.id} FOR UPDATE`;

    const filledCount = await tx.recruitmentEntry.count({
      where: { publicRecruitmentId: recruitment.id, status: { not: "REJECTED" } },
    });
    if (filledCount >= recruitment.maxEntries) {
      throw new Error("recruitment_full");
    }

    const entry = await upsertRecruitmentEntry(tx, recruitment.id, params.staffUserId);

    // 依頼主の所属ではなく、派遣会社から配属されているスタッフが自分でエントリーした
    // 場合は、派遣会社がアサインしたときと同じく「派遣会社のシフト」として作る。
    // 依頼主のシフトとして作ると、スタッフ本人と派遣会社のカレンダーに載らず、
    // 派遣会社の給料計算・請求書にも入らないため。
    // 派遣会社が依頼主の代わりに出したオーダーに、派遣会社のスタッフが応募した時は、その依頼主の現場のシフトにする
    const onBehalfRelationship = recruitment.companyRelationshipId
      ? await tx.companyRelationship.findUnique({ where: { id: recruitment.companyRelationshipId } })
      : null;
    const placementRelationship =
      onBehalfRelationship && onBehalfRelationship.agencyCompanyId === recruitment.companyId
        ? { id: onBehalfRelationship.id, agencyCompanyId: recruitment.companyId }
        : await findAgencyPlacementForApply(tx, recruitment.companyId, params.staffUserId);
    if (await hasOnlyEndedContracts(tx, placementRelationship?.agencyCompanyId ?? recruitment.companyId, params.staffUserId)) {
      throw new Error("contract_ended");
    }
    if (placementRelationship) {
      const existingTaskName = await tx.companyPlacementRate.findFirst({
        where: {
          companyId: placementRelationship.agencyCompanyId,
          companyRelationshipId: placementRelationship.id,
          taskName: recruitment.title,
        },
      });
      if (!existingTaskName) {
        await tx.companyPlacementRate.create({
          data: {
            companyId: placementRelationship.agencyCompanyId,
            companyRelationshipId: placementRelationship.id,
            taskName: recruitment.title,
          },
        });
      }
    }

    const shift = await tx.shift.create({
      data: placementRelationship
        ? {
            companyId: placementRelationship.agencyCompanyId,
            teamId: null,
            staffUserId: params.staffUserId,
            source: "CLIENT",
            companyRelationshipId: placementRelationship.id,
            taskName: recruitment.title,
            date: recruitment.date,
            startTime: recruitment.startTime,
            endTime: recruitment.endTime,
            isAllDay: false,
            isUndecided: recruitment.isUndecided,
            note: recruitment.title,
            createdVia: "PUBLIC_RECRUIT_ENTRY",
            createdByCompanyId: recruitment.companyId,
            publicRecruitmentId: recruitment.id,
          }
        : {
            companyId: recruitment.companyId,
            teamId: recruitment.teamId,
            staffUserId: params.staffUserId,
            source: "INHOUSE",
            date: recruitment.date,
            startTime: recruitment.startTime,
            endTime: recruitment.endTime,
            isAllDay: false,
            isUndecided: recruitment.isUndecided,
            note: recruitment.title,
            createdVia: "PUBLIC_RECRUIT_ENTRY",
            createdByCompanyId: recruitment.companyId,
            publicRecruitmentId: recruitment.id,
          },
    });
    await releaseHeldShiftsOnReassign(tx, params.staffUserId, recruitment.date);

    await tx.recruitmentEntry.update({
      where: { id: entry.id },
      data: { resultingShiftId: shift.id },
    });

    await refundRecruitmentSlotIfAlreadyKnown(tx, recruitment, alreadyKnown, params.staffUserId);

    return { entry, shift };
  });
}

export type StaffOrigin = { kind: "SELF" } | { kind: "PLACEMENT"; agencyCompanyName: string } | { kind: "PUBLIC" };

// source=INHOUSE のシフト（＝この会社自身のカレンダー上の勤務）に立っている
// staffUserIdが、実際には自社の名簿メンバーなのか、配属記録のある他社（派遣
// 会社）のスタッフなのか、それ以外（公開募集で見ず知らずの人が応募してきた）
// なのかを判定する。source=CLIENT（自社スタッフを他社へ派遣した側）には
// 使わない — そちらは既存のclientName表示で足りる。
export async function resolveStaffOrigins(params: {
  companyId: string;
  staffUserIds: string[];
}): Promise<Map<string, StaffOrigin>> {
  const uniqueIds = [...new Set(params.staffUserIds)];
  const result = new Map<string, StaffOrigin>();
  if (uniqueIds.length === 0) return result;

  const memberships = await prisma.companyMembership.findMany({
    where: { companyId: params.companyId, userId: { in: uniqueIds } },
    select: { userId: true },
  });
  const memberIds = new Set(memberships.map((m) => m.userId));

  const remainingIds = uniqueIds.filter((id) => !memberIds.has(id));
  const placements = remainingIds.length
    ? await prisma.staffPlacement.findMany({
        where: {
          staffUserId: { in: remainingIds },
          active: true,
          companyRelationship: { clientCompanyId: params.companyId, status: "ACTIVE" },
        },
        select: { staffUserId: true, companyRelationship: { select: { agencyCompany: { select: { name: true } } } } },
      })
    : [];
  const placementNames = new Map(placements.map((p) => [p.staffUserId, p.companyRelationship.agencyCompany?.name]));

  for (const id of uniqueIds) {
    if (memberIds.has(id)) {
      result.set(id, { kind: "SELF" });
    } else if (placementNames.has(id)) {
      result.set(id, { kind: "PLACEMENT", agencyCompanyName: placementNames.get(id) ?? "配属先" });
    } else {
      result.set(id, { kind: "PUBLIC" });
    }
  }
  return result;
}


const WEEKDAY_LABELS = ["日", "月", "火", "水", "木", "金", "土"];

// 募集を作った後に「追加のお知らせ」を書き足す。エントリー済み・確定済みの
// スタッフ全員のホームのお知らせ欄に出し、notify=trueの時だけプッシュ通知
// （受け取れない人にはメール）でも知らせる。誰に届けたかを返す。
export async function addRecruitmentAnnouncement(params: {
  recruitmentId: string;
  actorCompanyId: string;
  actorUserId: string;
  body: string;
  notify: boolean;
}) {
  const body = params.body.trim();
  if (!body) throw new Error("empty_body");
  if (body.length > 1000) throw new Error("too_long");

  const recruitment = await prisma.publicRecruitment.findUniqueOrThrow({
    where: { id: params.recruitmentId },
    include: { company: true },
  });
  if (recruitment.companyId !== params.actorCompanyId) throw new Error("forbidden");

  const [shifts, entries] = await Promise.all([
    prisma.shift.findMany({
      where: { publicRecruitmentId: recruitment.id, status: { in: ["CONFIRMED", "ON_HOLD"] } },
      select: { staffUserId: true },
    }),
    prisma.recruitmentEntry.findMany({
      where: { publicRecruitmentId: recruitment.id, status: { in: ["APPLIED", "CONFIRMED"] } },
      select: { staffUserId: true },
    }),
  ]);
  const candidateIds = [...new Set([...shifts, ...entries].map((r) => r.staffUserId))];
  const recipients = await prisma.user.findMany({
    where: { id: { in: candidateIds }, isProxy: false },
    select: { id: true },
  });
  const recipientIds = recipients.map((u) => u.id);

  const d = recruitment.date;
  const dateLabel = `${d.getUTCMonth() + 1}月${d.getUTCDate()}日（${WEEKDAY_LABELS[d.getUTCDay()]}）`;
  const heading = `${recruitment.company.name}・${dateLabel} ${recruitment.title}`;

  const announcement = await prisma.$transaction(async (tx) => {
    const created = await tx.recruitmentAnnouncement.create({
      data: { publicRecruitmentId: recruitment.id, body, notified: params.notify, createdByUserId: params.actorUserId },
    });
    if (recipientIds.length > 0) {
      await tx.staffNotice.createMany({
        data: recipientIds.map((staffUserId) => ({
          companyId: recruitment.companyId,
          staffUserId,
          message: `【${heading}】${body}`,
          recruitmentAnnouncementId: created.id,
        })),
      });
    }
    return created;
  });

  return { announcement, recipientIds, heading, dateLabel, companyName: recruitment.company.name, title: recruitment.title };
}

// 追加したお知らせを削除する（書き間違い等）。スタッフのお知らせ欄に出ている
// 分も一緒に消える。送ってしまったプッシュ通知・メールは取り消せない。
export async function deleteRecruitmentAnnouncement(params: { announcementId: string; actorCompanyId: string }) {
  const announcement = await prisma.recruitmentAnnouncement.findUniqueOrThrow({
    where: { id: params.announcementId },
    include: { publicRecruitment: true },
  });
  if (announcement.publicRecruitment.companyId !== params.actorCompanyId) throw new Error("forbidden");
  await prisma.recruitmentAnnouncement.delete({ where: { id: announcement.id } });
  return announcement;
}
