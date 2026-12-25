import {
  runShiftRequestDigest,
  runShiftStartReminders,
  runUnsubmittedReportPushReminders,
  runEveningUnsubmittedReminders,
  runUnsubmittedWorkReportReminders,
  runContractConsentReminders,
  runWorkReportDigests,
} from "@/lib/domain/emailNotifications";
import { protectLegacyFiles } from "@/lib/domain/privateFiles";
import { countOddReports, listOddReports } from "@/lib/domain/reportAudit";
import { expirePaidLeave, fillMissingHireDates } from "@/lib/domain/paidLeave";
import { cleanUpOrphanFiles } from "@/lib/domain/orphanFiles";

// 以前のファイルの置き換え（protectLegacyFiles）は40秒で区切る
export const maxDuration = 60;

// Vercelの無料(Hobby)プランのCronは1日1回までしか使えないため、この受付口は
// SupabaseのCron（pg_cron＋pg_net、webapp/supabase/notifications-cron.sql）から
// 5分おき・週1回で叩く。GitHub Actionsの定期実行（.github/workflows/
// notifications-cron.yml）は混雑時に数時間おきまで間引かれるため、5分おきの
// ジョブの予備としてだけ残している（各リマインドは送信済みの目印で二重送信しない）。CRON_SECRETを知らない第三者が実行できないよう、共有シークレット
// で簡易認証する。
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return new Response("cron not configured", { status: 500 });
  }

  const auth = request.headers.get("authorization");
  if (auth !== `Bearer ${secret}`) {
    return new Response("unauthorized", { status: 401 });
  }

  const url = new URL(request.url);
  const job = url.searchParams.get("job");
  // 時刻で動きが変わるリマインド（朝6時・20時）を確かめるためのテスト用の
  // 現在時刻。本番では受け付けない。
  const nowParam = process.env.NODE_ENV !== "production" ? url.searchParams.get("now") : null;
  const now = nowParam ? new Date(nowParam) : new Date();

  switch (job) {
    case "shift-start-reminders":
      await runShiftStartReminders(now);
      // 退勤3時間後の未提出リマインド（同じ5分おきのジョブで動かす）
      await runUnsubmittedReportPushReminders();
      // 当日20時の未提出リマインド（退勤の打刻忘れも拾う）
      await runEveningUnsubmittedReminders(now);
      // 業務報告のまとめメール（会社が選んだ時刻に1日1回）
      await runWorkReportDigests(now);
      break;
    case "shift-request-digest": {
      const startedAt = Date.now();
      await runShiftRequestDigest();
      // 入社日が空の人に、雇用契約書の開始日を仮で入れる
      await fillMissingHireDates().catch((err) => console.error("[hire-date] failed", err));
      // 付与から2年たった有給を残日数から引く
      await expirePaidLeave().catch((err) => console.error("[paid-leave-expiry] failed", err));
      // 公開で置いていた頃の身分証などが残っていれば、暗号化したものに置き換える（1日1回のついで）
      await protectLegacyFiles().catch((err) => console.error("[private-files] failed", err));
      // どこにも使われずに残っているファイルの片付け（残り時間で。消し切れない分は翌日）
      await cleanUpOrphanFiles(true, 45_000 - (Date.now() - startedAt)).catch((err) => console.error("[orphan-files] failed", err));
      break;
    }
    case "protect-legacy-files":
      return Response.json({ ok: true, job, ...(await protectLegacyFiles()) });
    // どこにも使われていないファイル。count は数えるだけ
    case "count-orphan-files":
      return Response.json({ ok: true, job, ...(await cleanUpOrphanFiles(false)) });
    case "delete-orphan-files":
      return Response.json({ ok: true, job, ...(await cleanUpOrphanFiles(true)) });
    // 勤務時間がおかしい業務報告を数えるだけ
    case "count-odd-reports":
      return Response.json({ ok: true, job, ...(await countOddReports()) });
    case "list-odd-reports":
      return Response.json({ ok: true, job, ...(await listOddReports()) });
    case "weekly-digest":
      await runUnsubmittedWorkReportReminders();
      await runContractConsentReminders();
      break;
    default:
      return new Response("unknown job", { status: 400 });
  }

  return new Response(JSON.stringify({ ok: true, job }), {
    headers: { "Content-Type": "application/json" },
  });
}
