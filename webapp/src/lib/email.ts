import "server-only";
import { Resend } from "resend";

// RESEND_API_KEYが未設定の間（ローカル開発・このリポジトリのCI環境など）は
// 実際には送信せず、リンクをコンソールに出すだけにする。本番でパスワード
// リセット/メールアドレス変更確認メールを実際に届けるには、Resendの
// アカウントを作成してRESEND_API_KEYとEMAIL_FROM（独自ドメイン未検証なら
// ひとまずonboarding@resend.devで可）をVercelの環境変数に設定すること。
const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;
const FROM = process.env.EMAIL_FROM || "TeeRA <onboarding@resend.dev>";

// 利用者が自由に書いた文章をメール本文（HTML）に入れる時に使う
function escapeHtml(text: string) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// HTMLからおおまかなプレーンテキスト版を自動生成する。複数の迷惑メール
// フィルタはHTML単体より両方揃っているメールを信頼しやすいため、全メール
// 共通で付与する（個別テンプレート側で書き分ける必要はない）。
function htmlToPlainText(html: string) {
  return html
    .replace(/<a[^>]*href="([^"]*)"[^>]*>.*?<\/a>/gi, "$1")
    .replace(/<\/(p|div|h[1-6])>/gi, "\n\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function sendMail(
  to: string,
  subject: string,
  html: string,
  attachments?: { filename: string; content: Buffer }[],
) {
  const text = htmlToPlainText(html);
  if (!resend) {
    const attached = attachments?.length ? ` 添付=${attachments.map((a) => `${a.filename}(${a.content.length}bytes)`).join(",")}` : "";
    console.log(`[email:fallback] RESEND_API_KEY未設定のため送信をスキップしました。宛先=${to} 件名=${subject}${attached}\n${html}`);
    return;
  }
  const result = await resend.emails.send({ from: FROM, to, subject, html, text, attachments });
  if (result.error) {
    console.error(`[email:resend-error] 宛先=${to} 件名=${subject}`, result.error);
  } else {
    console.log(`[email:sent] id=${result.data?.id} 宛先=${to} 件名=${subject}`);
  }
}

// 全メール共通のカード型レイアウト。アプリ本体のヘッダー（濃い緑＋金の
// 下線、CompanyShell/StaffShell参照）と同じ配色に揃える。
function emailLayout(title: string, bodyHtml: string) {
  return `<div style="background:#f5f6f3;padding:32px 16px;font-family:'Hiragino Kaku Gothic ProN','Hiragino Sans','Yu Gothic',sans-serif;color:#1c2b26;">
  <div style="max-width:480px;margin:0 auto;">
    <div style="background:#0b3d2e;border-bottom:3px solid #c9a24b;border-radius:16px 16px 0 0;padding:18px 24px;text-align:center;">
      <span style="font-size:20px;font-weight:bold;color:#f4ead0;letter-spacing:0.05em;">TeeRA</span>
    </div>
    <div style="background:#ffffff;border-radius:0 0 16px 16px;padding:28px 24px;">
      <h1 style="margin:0 0 16px;font-size:16px;font-weight:bold;color:#0b3d2e;">${title}</h1>
      ${bodyHtml}
    </div>
    <p style="text-align:center;color:#9aa39c;font-size:11px;margin:16px 0 0;">このメールはTeeRAから自動送信されています。</p>
  </div>
</div>`;
}

// 宛先が特定の個人（スタッフ本人・会員登録メールアドレス）である場合に使う。
function greeting(name: string) {
  return `<p style="margin:0 0 12px;font-size:14px;line-height:1.6;">${escapeHtml(name)}様</p>`;
}

// 宛先が会社の共有受信箱(notificationEmail)の場合に使う — 誰が開くか
// 分からない共有アドレスなので、個人名の「様」ではなく会社名に「御中」を
// 付ける。
function companyGreeting(companyName: string) {
  return `<p style="margin:0 0 12px;font-size:14px;line-height:1.6;">${escapeHtml(companyName)}　御中</p>`;
}

function infoRow(label: string, value: string) {
  return `<p style="margin:0 0 6px;font-size:14px;line-height:1.6;"><span style="color:#8b968e;">${escapeHtml(label)}：</span>${escapeHtml(value)}</p>`;
}

function button(url: string, label: string) {
  return `<p style="margin:20px 0 0;"><a href="${url}" style="display:inline-block;padding:11px 24px;background:#0b3d2e;color:#f4ead0;text-decoration:none;border-radius:8px;font-weight:bold;font-size:14px;">${label}</a></p>`;
}

function note(html: string) {
  return `<p style="margin:16px 0 0;font-size:12px;color:#8b968e;line-height:1.6;">${html}</p>`;
}

// 雇用契約書に同意した直後に、本人へ控え（同意の記録つきPDF）を送る。
// 本人以外が同意していた場合に本人が気づけるようにするのも目的。
export async function sendContractConsentCopyEmail(params: {
  to: string;
  name: string;
  companyName: string;
  consentedAtLabel: string;
  pdf: Buffer;
}) {
  await sendMail(
    params.to,
    `【TeeRA】雇用契約書の控え（${params.companyName}）`,
    emailLayout(
      "雇用契約書の控え",
      `${greeting(params.name)}
       <p style="margin:0 0 12px;font-size:14px;line-height:1.6;">${escapeHtml(params.companyName)}との雇用契約書に同意しました。控えとして、同意した内容のPDFを添付します。</p>
       ${infoRow("同意日時", params.consentedAtLabel)}
       ${note("心当たりがない場合は、すぐに" + params.companyName + "へご連絡ください。")}`,
    ),
    [{ filename: "雇用契約書.pdf", content: params.pdf }],
  );
}

export async function sendPasswordResetEmail(to: string, name: string, resetUrl: string) {
  await sendMail(
    to,
    "【TeeRA】パスワード再設定のご案内",
    emailLayout(
      "パスワード再設定のご案内",
      `${greeting(name)}
       <p style="margin:0;font-size:14px;line-height:1.6;">パスワード再設定のリクエストを受け付けました。以下のボタンから新しいパスワードを設定してください（1時間有効）。</p>
       ${button(resetUrl, "パスワードを再設定する")}
       ${note("心当たりがない場合はこのメールを破棄してください。")}`,
    ),
  );
}

export async function sendEmailChangeConfirmation(to: string, name: string, confirmUrl: string) {
  await sendMail(
    to,
    "【TeeRA】メールアドレス変更の確認",
    emailLayout(
      "メールアドレス変更の確認",
      `${greeting(name)}
       <p style="margin:0;font-size:14px;line-height:1.6;">このメールアドレスへの変更が申請されました。以下のボタンを押すと変更が確定します（1時間有効）。</p>
       ${button(confirmUrl, "変更を確定する")}
       ${note("心当たりがない場合はこのメールを破棄してください。")}`,
    ),
  );
}

// 変更の後、前のアドレスへ知らせる（本人以外が変えた時に気づけるように）
export async function sendEmailChangedNotice(to: string, name: string, supportEmail: string) {
  await sendMail(
    to,
    "【TeeRA】メールアドレスが変更されました",
    emailLayout(
      "メールアドレスが変更されました",
      `${greeting(name)}
       <p style="margin:0;font-size:14px;line-height:1.6;">TeeRAのログイン用メールアドレスが、別のアドレスに変更されました。このアドレスでは、もうログインできません。</p>
       ${note(`ご自身で変更した場合は対応は不要です。心当たりがない場合は、すぐに ${supportEmail} へご連絡ください。`)}`,
    ),
  );
}

export async function sendRegistrationConfirmEmail(to: string, name: string, confirmUrl: string) {
  await sendMail(
    to,
    "【TeeRA】登録を完了してください",
    emailLayout(
      "登録を完了してください",
      `${greeting(name)}
       <p style="margin:0;font-size:14px;line-height:1.6;">TeeRAへのご登録ありがとうございます。以下のボタンから登録を完了してください（24時間有効）。</p>
       ${button(confirmUrl, "登録を完了する")}
       ${note("心当たりがない場合はこのメールを破棄してください。届かない場合は迷惑メールフォルダもご確認ください。")}`,
    ),
  );
}

export async function sendCompanyApplicationEmail(to: string, name: string, url: string) {
  await sendMail(
    to,
    "【TeeRA】会社の登録用URL",
    emailLayout(
      "会社の登録用URL",
      `${greeting(name)}
       <p style="margin:0;font-size:14px;line-height:1.6;">お申し込みありがとうございます。以下のボタンから会社の登録を完了してください（24時間有効）。</p>
       ${button(url, "会社を登録する")}
       ${note("スタッフの方は、会社から届く招待URLを開くと参加できます。")}`,
    ),
  );
}

export async function sendLoginMagicLinkEmail(to: string, name: string, loginUrl: string, code: string) {
  await sendMail(
    to,
    `【TeeRA】ログインコード ${code}`,
    emailLayout(
      "ログイン用のコードとリンク",
      `${greeting(name)}
       <p style="margin:0;font-size:14px;line-height:1.6;">ホーム画面に追加したアプリでログインする場合は、アプリの画面に次のコードを入力してください。</p>
       <p style="margin:16px 0 0;text-align:center;font-size:30px;font-weight:bold;letter-spacing:0.3em;color:#0b3d2e;">${code}</p>
       <p style="margin:20px 0 0;font-size:14px;line-height:1.6;">ブラウザ（パソコンなど）でログインする場合は、以下のボタンからもログインできます。</p>
       ${button(loginUrl, "ログインする")}
       ${note("コード・リンクとも15分間有効で、1回だけ使えます。パスワードを設定している方は、続けてパスワードを入力してください。")}
       ${note("心当たりがない場合はこのメールを破棄してください。届かない場合は迷惑メールフォルダもご確認ください。")}`,
    ),
  );
}

// ログインがあったことを本人に知らせる（身に覚えのないログインにすぐ気づけるように）
export async function sendLoginNotificationEmail(to: string, name: string, params: { at: string; device: string; accountUrl: string }) {
  await sendMail(
    to,
    "【TeeRA】ログインがありました",
    emailLayout(
      "ログインがありました",
      `${greeting(name)}
       <p style="margin:0;font-size:14px;line-height:1.6;">あなたのアカウントにログインがありました。</p>
       <p style="margin:12px 0 0;font-size:14px;line-height:1.6;">日時：${params.at}<br>端末：${params.device}</p>
       ${button(params.accountUrl, "アカウント設定を開く")}
       ${note("ご自身のログインであれば対応は不要です。心当たりがない場合は、アカウント設定の「すべての端末からログアウト」を押し、メールのパスワードも変更してください。")}`,
    ),
  );
}

// 「パスワードを忘れた」からの再設定を受け付けたことと、取り消し方を知らせる
export async function sendPasswordResetScheduledEmail(to: string, name: string, params: { effectiveAt: string; cancelUrl: string }) {
  await sendMail(
    to,
    "【TeeRA】パスワードの再設定を受け付けました",
    emailLayout(
      "パスワードの再設定を受け付けました",
      `${greeting(name)}
       <p style="margin:0;font-size:14px;line-height:1.6;">新しいパスワードは <strong>${params.effectiveAt}</strong> から使えるようになります。安全のため、受け付けから24時間後に切り替わります（それまでは元のパスワードのままです）。</p>
       ${button(params.cancelUrl, "再設定を取り消す")}
       ${note("ご自身で申し込んだ場合は対応は不要です。心当たりがない場合は、すぐに上のボタンで取り消し、メールのパスワードも変更してください。")}`,
    ),
  );
}

export async function sendWorkReportSubmittedEmail(
  to: string,
  params: {
    companyName: string;
    staffName: string;
    date: string;
    timeLabel: string;
    // 欠勤・勤務先からのキャンセルの場合のみセット。WORKEDの通常報告では
    // null — 時間・業務内容の代わりに結果をはっきり出す（そうしないと
    // 予定時刻や「未定」しか見えず、欠勤・キャンセルだと気づけない）。
    outcomeLabel: string | null;
    taskLabel: string;
    approveUrl: string;
    reviewUrl: string;
  },
) {
  const title = params.outcomeLabel ? `${params.outcomeLabel}の報告が届きました` : "業務報告が届きました";
  const details = params.outcomeLabel
    ? infoRow("結果", params.outcomeLabel)
    : `${infoRow("時間", params.timeLabel)}
       ${infoRow("業務内容", params.taskLabel)}`;
  const buttonLabel = params.outcomeLabel ? "確認する" : "承認する";
  await sendMail(
    to,
    `【TeeRA】${title}`,
    emailLayout(
      title,
      `${companyGreeting(params.companyName)}
       ${infoRow("申請者", `${params.staffName}さん`)}
       ${infoRow("日付", params.date)}
       ${details}
       ${button(params.approveUrl, buttonLabel)}
       ${note(`内容を修正して差し戻す場合は、アプリを開いて操作してください。<br><a href="${params.reviewUrl}" style="color:#0b3d2e;">${params.reviewUrl}</a>`)}`,
    ),
  );
}

// 業務報告のまとめ（1日1回）。届いた報告の一覧と、まだ承認していない件数。
export async function sendWorkReportDigestEmail(
  to: string,
  params: {
    companyName: string;
    items: {
      staffName: string;
      date: string;
      timeLabel: string;
      outcomeLabel: string | null;
      taskLabel: string;
      approved: boolean;
      approveUrl: string | null;
    }[];
    pendingCount: number;
    reviewUrl: string;
  },
) {
  const rows = params.items
    .map(
      (i) =>
        `<tr>
          <td style="padding:6px 8px;border-bottom:1px solid #eef0ec;white-space:nowrap;">${i.date.slice(5).replace("-", "/")}</td>
          <td style="padding:6px 8px;border-bottom:1px solid #eef0ec;">${i.staffName}</td>
          <td style="padding:6px 8px;border-bottom:1px solid #eef0ec;">${i.outcomeLabel ?? `${i.timeLabel}<br><span style="color:#8b968e;">${i.taskLabel}</span>`}${i.approved ? '<br><span style="color:#8b968e;">承認済み</span>' : ""}</td>
          <td style="padding:6px 8px;border-bottom:1px solid #eef0ec;white-space:nowrap;text-align:right;">${i.approveUrl ? `<a href="${i.approveUrl}" style="color:#0b3d2e;font-weight:bold;">${i.outcomeLabel ? "確認" : "承認"}</a>` : ""}</td>
        </tr>`,
    )
    .join("");
  await sendMail(
    to,
    `【TeeRA】業務報告のまとめ（${params.items.length}件）`,
    emailLayout(
      "業務報告のまとめ",
      `${companyGreeting(params.companyName)}
       <p style="margin:0 0 12px;font-size:14px;line-height:1.6;">前回のお知らせから<strong>${params.items.length}件</strong>の業務報告が届きました。まだ承認していない報告は<strong>${params.pendingCount}件</strong>です。</p>
       <table style="width:100%;border-collapse:collapse;font-size:13px;line-height:1.5;">${rows}</table>
       ${button(params.reviewUrl, "確認・承認する")}`,
    ),
  );
}

export async function sendShiftRequestDigestEmail(to: string, companyName: string, count: number, reviewUrl: string) {
  await sendMail(
    to,
    "【TeeRA】未確定のシフト希望があります",
    emailLayout(
      "未確定のシフト希望があります",
      `${companyGreeting(companyName)}
       <p style="margin:0;font-size:14px;line-height:1.6;">現在、確定待ちのシフト希望が<strong>${count}件</strong>あります。</p>
       ${button(reviewUrl, "確認する")}`,
    ),
  );
}

export async function sendPromoOrderEmail(
  to: string,
  params: { companyName: string; staffName: string; itemName: string; reviewUrl: string },
) {
  await sendMail(
    to,
    "【TeeRA】販促品の注文が届きました",
    emailLayout(
      "販促品の注文が届きました",
      `${companyGreeting(params.companyName)}
       ${infoRow("スタッフ", `${params.staffName}さん`)}
       ${infoRow("商品", params.itemName)}
       ${button(params.reviewUrl, "確認する")}`,
    ),
  );
}

export async function sendShiftReminderEmail(
  to: string,
  params: {
    staffName: string;
    companyName: string;
    date: string;
    timeLabel: string;
    taskLabel: string | null;
    appUrl: string;
    isAllDay?: boolean;
    // 公開募集経由のシフトのみ — 応募条件/服装/持ち物/集合場所などの
    // 構造化項目(extraItems)と自由記述の備考(note)。
    recruitmentExtraItems?: { label: string; value: string }[];
    recruitmentNote?: string | null;
  },
) {
  // 実際の送信タイミングはCronの実行間隔に左右され「ちょうど1時間前」とは
  // 限らない（emailNotifications.tsのrunShiftStartReminders参照）ため、
  // 具体的な時間を断定しない文言にしている。
  const intro = params.isAllDay
    ? `本日、${escapeHtml(params.companyName)}でのシフトがあります。`
    : `${escapeHtml(params.companyName)}でのシフトの時間が近づいています。`;
  const extraItemsHtml = (params.recruitmentExtraItems ?? []).map((i) => infoRow(i.label, i.value)).join("");
  const recruitmentDetailsHtml =
    extraItemsHtml || params.recruitmentNote
      ? `<p style="margin:16px 0 4px;font-size:12px;font-weight:bold;color:#8b968e;">${extraItemsHtml ? "募集時の詳細" : "備考"}</p>
         ${extraItemsHtml}
         ${params.recruitmentNote ? `<p style="margin:8px 0 0;font-size:13px;line-height:1.6;white-space:pre-wrap;">${escapeHtml(params.recruitmentNote)}</p>` : ""}`
      : "";
  await sendMail(
    to,
    "【TeeRA】まもなくシフトの時間です",
    emailLayout(
      "まもなくシフトの時間です",
      `${greeting(params.staffName)}
       <p style="margin:0 0 12px;font-size:14px;line-height:1.6;">${intro}</p>
       ${infoRow("日付", params.date)}
       ${infoRow("時間", params.timeLabel)}
       ${infoRow("勤務先", params.companyName)}
       ${params.taskLabel ? infoRow("業務内容", params.taskLabel) : ""}
       ${recruitmentDetailsHtml}
       ${button(params.appUrl, "打刻画面を開く")}`,
    ),
  );
}

export async function sendShiftTimeChangedEmail(
  to: string,
  params: {
    staffName: string;
    title: string;
    intro: string;
    dateLabel: string;
    workplace: string;
    timeLabel: string;
    previousTimeLabel: string | null;
    taskLabel: string | null;
    appUrl: string;
  },
) {
  await sendMail(
    to,
    `【TeeRA】${params.title}（${params.dateLabel}）`,
    emailLayout(
      params.title,
      `${greeting(params.staffName)}
       <p style="margin:0 0 12px;font-size:14px;line-height:1.6;">${params.intro}</p>
       ${infoRow("日付", params.dateLabel)}
       ${infoRow("出勤時間", params.timeLabel)}
       ${params.previousTimeLabel ? infoRow("変更前", params.previousTimeLabel) : ""}
       ${infoRow("勤務先", params.workplace)}
       ${params.taskLabel ? infoRow("業務内容", params.taskLabel) : ""}
       ${button(params.appUrl, "シフトを確認する")}`,
    ),
  );
}

// シフトがなくなった・勤務先が変わった等を、プッシュ通知を受け取れない人に知らせる
export async function sendStaffShiftNoticeEmail(to: string, params: { staffName: string; title: string; message: string; appUrl: string; buttonLabel?: string }) {
  await sendMail(
    to,
    `【TeeRA】${params.title}`,
    emailLayout(
      params.title,
      `${greeting(params.staffName)}
       <p style="margin:0 0 12px;font-size:14px;line-height:1.6;">${escapeHtml(params.message)}</p>
       ${button(params.appUrl, params.buttonLabel ?? "シフトを確認する")}`,
    ),
  );
}

export async function sendUnsubmittedWorkReportReminderEmail(to: string, name: string, count: number, appUrl: string) {
  await sendMail(
    to,
    "【TeeRA】未提出の業務報告があります",
    emailLayout(
      "未提出の業務報告があります",
      `${greeting(name)}
       <p style="margin:0;font-size:14px;line-height:1.6;">提出がまだの業務報告が<strong>${count}件</strong>あります。お手すきの際にご提出ください。</p>
       ${button(appUrl, "アプリを開く")}`,
    ),
  );
}

export async function sendContractConsentReminderEmail(to: string, name: string, companyNames: string[], appUrl: string) {
  await sendMail(
    to,
    "【TeeRA】契約書の確認をお願いします",
    emailLayout(
      "契約書の確認をお願いします",
      `${greeting(name)}
       <p style="margin:0 0 8px;font-size:14px;line-height:1.6;">以下の会社から届いている契約書が、まだ確認・同意待ちのままです。</p>
       <p style="margin:0;font-size:14px;font-weight:bold;">${escapeHtml(companyNames.join("、"))}</p>
       ${button(appUrl, "アプリを開く")}`,
    ),
  );
}

// 依頼主がオーダーを取り消し、派遣元のスタッフのシフトが取り消された時の連絡。
export async function sendRecruitmentAnnouncementEmail(
  to: string,
  params: { staffName: string; heading: string; body: string; appUrl: string },
) {
  await sendMail(
    to,
    `【TeeRA】募集のお知らせ（${params.heading}）`,
    emailLayout(
      "募集のお知らせが追加されました",
      `${greeting(params.staffName)}
       <p style="margin:0 0 12px;font-size:14px;line-height:1.6;">エントリーしている募集に、お知らせが追加されました。</p>
       ${infoRow("募集", params.heading)}
       <p style="margin:12px 0 0;font-size:14px;line-height:1.7;white-space:pre-wrap;">${escapeHtml(params.body)}</p>
       ${button(params.appUrl, "TeeRAを開く")}`,
    ),
  );
}

export async function sendClientTimeChangeEmail(
  to: string,
  params: { companyName: string; clientName: string; lines: string[]; reviewUrl: string },
) {
  await sendMail(
    to,
    "【TeeRA】依頼主が出勤時間を変更しました",
    emailLayout(
      "依頼主が出勤時間を変更しました",
      `${companyGreeting(params.companyName)}
       ${infoRow("依頼主", params.clientName)}
       ${params.lines.map((l) => infoRow("変更", l)).join("")}
       <p style="margin:12px 0 0;font-size:13px;line-height:1.6;">スタッフ本人には、新しい出勤時間をお知らせ済みです。</p>
       ${button(params.reviewUrl, "カレンダーで確認する")}`,
    ),
  );
}

export async function sendClientOrderEmail(
  to: string,
  params: { companyName: string; clientName: string; dateLabel: string; title: string; reviewUrl: string },
) {
  await sendMail(
    to,
    "【TeeRA】依頼主からオーダーが届きました",
    emailLayout(
      "依頼主からオーダーが届きました",
      `${companyGreeting(params.companyName)}
       ${infoRow("依頼主", params.clientName)}
       ${infoRow("日付", params.dateLabel)}
       ${infoRow("内容", params.title)}
       ${button(params.reviewUrl, "カレンダーで確認する")}`,
    ),
  );
}

export async function sendClientCancellationEmail(
  to: string,
  params: { companyName: string; clientName: string; lines: string[]; totalFee: number; reviewUrl: string },
) {
  await sendMail(
    to,
    "【TeeRA】依頼主がシフトを取り消しました",
    emailLayout(
      "依頼主がシフトを取り消しました",
      `${companyGreeting(params.companyName)}
       ${infoRow("依頼主", params.clientName)}
       ${params.lines.map((l) => infoRow("取り消し", l)).join("")}
       ${params.totalFee > 0 ? infoRow("キャンセル料", `合計${params.totalFee.toLocaleString()}円（その月の請求書に自動で記載されます）`) : ""}
       ${button(params.reviewUrl, "カレンダーで確認する")}`,
    ),
  );
}
