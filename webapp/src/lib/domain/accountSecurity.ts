import "server-only";
import { LEGAL_OPERATOR, LEGAL_VERSION } from "@/lib/legal";
import { randomBytes, randomInt, createHash, timingSafeEqual } from "node:crypto";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { safeRedirectPath } from "@/lib/safeRedirect";
import {
  sendPasswordResetEmail,
  sendEmailChangeConfirmation,
  sendEmailChangedNotice,
  sendCompanyApplicationEmail,
  sendRegistrationConfirmEmail,
  sendLoginMagicLinkEmail,
  sendLoginNotificationEmail,
  sendPasswordResetScheduledEmail,
} from "@/lib/email";

const TOKEN_TTL_MS = 60 * 60 * 1000; // 1時間（パスワードリセット・メール変更確認）
const MAGIC_LINK_TTL_MS = 24 * 60 * 60 * 1000; // 24時間（登録確認のリンクはすぐ見るとは限らないため長め）
const LOGIN_MAGIC_LINK_TTL_MS = 15 * 60 * 1000; // 15分（ログイン用のリンク。盗み見・転送されても使える時間を短くする）
const PASSWORD_STEP_TTL_MS = 10 * 60 * 1000; // リンクを開いてからパスワードを入れるまでの猶予
const PASSWORD_STEP_VERIFIED_TTL_MS = 2 * 60 * 1000; // パスワード確認後、ログイン処理を終えるまでの猶予
const MAX_PASSWORD_ATTEMPTS = 5; // これだけ続けて間違えたらロックする
const PASSWORD_LOCK_MS = 15 * 60 * 1000;
const MAX_LOGIN_CODE_ATTEMPTS = 5; // ログインコードをこれだけ間違えたら、そのコードは使えなくする
const PASSWORD_RESET_DELAY_MS = 24 * 60 * 60 * 1000; // 「パスワードを忘れた」からの再設定が有効になるまで
const RESEND_COOLDOWN_MS = 60 * 1000; // 同じ用途への連投防止（嫌がらせメール対策）

function generateToken() {
  return randomBytes(24).toString("base64url");
}

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function absoluteUrl(path: string) {
  const base = process.env.NEXTAUTH_URL ?? "http://localhost:3000";
  return `${base}${path}`;
}

// 直近RESEND_COOLDOWN_MS以内に同じユーザー・同じ種別宛てに未使用トークンを
// 発行済みなら、新しく送らず既存のものをそのまま使う（連打によるメール
// 連投を防ぐ）。呼び出し側はこの有無に関わらず同じ成功表示をする。
async function wasRecentlySent(userId: string, kind: "PASSWORD_RESET" | "EMAIL_CHANGE" | "MAGIC_LINK", newEmail?: string) {
  const recent = await prisma.accountActionToken.findFirst({
    where: {
      userId,
      kind,
      newEmail,
      usedAt: null,
      createdAt: { gt: new Date(Date.now() - RESEND_COOLDOWN_MS) },
      // ログインコードを間違え続けて使えなくなったものは数えない（すぐ送り直せるように）
      codeAttempts: { lt: MAX_LOGIN_CODE_ATTEMPTS },
    },
  });
  return Boolean(recent);
}

// メールアドレスの存在有無を外部に漏らさないため、ユーザーが見つからない
// 場合も何もせず正常終了する（呼び出し側は常に同じ案内文を表示する）。
export async function requestPasswordReset(email: string) {
  const user = await prisma.user.findUnique({ where: { email: email.toLowerCase().trim() } });
  if (!user) return;
  if (await wasRecentlySent(user.id, "PASSWORD_RESET")) return;

  const token = generateToken();
  await prisma.accountActionToken.create({
    data: {
      tokenHash: hashToken(token),
      kind: "PASSWORD_RESET",
      userId: user.id,
      expiresAt: new Date(Date.now() + TOKEN_TTL_MS),
    },
  });

  await sendPasswordResetEmail(user.email, user.name, absoluteUrl(`/reset-password/${token}`));
}

async function consumeToken(token: string, kind: "PASSWORD_RESET" | "EMAIL_CHANGE" | "MAGIC_LINK" | "PASSWORD_RESET_CANCEL") {
  const record = await prisma.accountActionToken.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!record || record.kind !== kind || record.usedAt || record.expiresAt < new Date()) {
    throw new Error("invalid_or_expired_token");
  }
  return record;
}

// 「パスワードを忘れた」からの再設定。すぐには切り替えず、24時間後に有効にする
// （メールを乗っ取った人がパスワードを作り直しても、本人が気づいて取り消せるように）。
// 受け付けたことと取り消しリンクをメールで知らせる。
export async function resetPassword(token: string, newPassword: string) {
  const record = await consumeToken(token, "PASSWORD_RESET");
  if (!record.userId) throw new Error("invalid_or_expired_token");
  const passwordHash = await bcrypt.hash(newPassword, 12);
  const effectiveAt = new Date(Date.now() + PASSWORD_RESET_DELAY_MS);
  const cancelToken = generateToken();

  const [user] = await prisma.$transaction([
    prisma.user.update({
      where: { id: record.userId },
      data: { pendingPasswordHash: passwordHash, pendingPasswordEffectiveAt: effectiveAt },
    }),
    prisma.accountActionToken.update({ where: { id: record.id }, data: { usedAt: new Date() } }),
    prisma.accountActionToken.create({
      data: {
        tokenHash: hashToken(cancelToken),
        kind: "PASSWORD_RESET_CANCEL",
        userId: record.userId,
        expiresAt: effectiveAt,
      },
    }),
  ]);

  await sendPasswordResetScheduledEmail(user.email, user.name, {
    effectiveAt: formatJstDateTime(effectiveAt),
    cancelUrl: absoluteUrl(`/cancel-password-reset/${cancelToken}`),
  });
  return effectiveAt;
}

// メールの「再設定を取り消す」リンクから
export async function cancelPasswordResetByToken(token: string) {
  const record = await consumeToken(token, "PASSWORD_RESET_CANCEL");
  if (!record.userId) throw new Error("invalid_or_expired_token");
  await prisma.$transaction([
    prisma.user.update({
      where: { id: record.userId },
      data: { pendingPasswordHash: null, pendingPasswordEffectiveAt: null },
    }),
    prisma.accountActionToken.update({ where: { id: record.id }, data: { usedAt: new Date() } }),
  ]);
}

// 申し込み中の再設定を無くす。パスワードを自分で変えた・外した時に残っていると、
// 24時間後に再設定の方へ勝手に切り替わってしまう
const NO_PENDING_PASSWORD = { pendingPasswordHash: null, pendingPasswordEffectiveAt: null };

async function revokePasswordResetLinks(userId: string) {
  await prisma.accountActionToken.updateMany({
    where: { userId, kind: { in: ["PASSWORD_RESET", "PASSWORD_RESET_CANCEL"] }, usedAt: null },
    data: { usedAt: new Date() },
  });
}

// アカウント設定の「取り消す」ボタンから
export async function cancelPendingPasswordReset(userId: string) {
  await prisma.user.update({
    where: { id: userId },
    data: { pendingPasswordHash: null, pendingPasswordEffectiveAt: null },
  });
}

// 再設定の受け付けから24時間たっていれば、新しいパスワードに切り替える。
// 切り替えたらほかの端末はログアウトさせる。
async function applyDuePendingPassword(userId: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  if (!user.pendingPasswordHash || !user.pendingPasswordEffectiveAt || user.pendingPasswordEffectiveAt > new Date()) {
    return user;
  }
  return prisma.user.update({
    where: { id: userId },
    data: {
      passwordHash: user.pendingPasswordHash,
      pendingPasswordHash: null,
      pendingPasswordEffectiveAt: null,
      failedPasswordAttempts: 0,
      passwordLockedUntil: null,
      sessionVersion: { increment: 1 },
    },
  }).then(async (updated) => {
    await revokeDeviceAccess(userId);
    return updated;
  });
}

// 「すべての端末からログアウト」。今の端末も含めてログアウトされる。
export async function logoutAllDevices(userId: string) {
  await prisma.user.update({ where: { id: userId }, data: { sessionVersion: { increment: 1 } } });
  await revokeDeviceAccess(userId);
}

function formatJstDateTime(date: Date) {
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

// User-Agentから「iPhone（Safari）」のような大まかな端末名を作る（ログイン通知用）
function describeDevice(userAgent: string | null) {
  if (!userAgent) return "不明";
  const os = /iPhone/.test(userAgent)
    ? "iPhone"
    : /iPad/.test(userAgent)
      ? "iPad"
      : /Android/.test(userAgent)
        ? "Android"
        : /Windows/.test(userAgent)
          ? "Windows"
          : /Mac OS X/.test(userAgent)
            ? "Mac"
            : "その他";
  const browser = /Edg\//.test(userAgent)
    ? "Edge"
    : /CriOS|Chrome\//.test(userAgent)
      ? "Chrome"
      : /FxiOS|Firefox\//.test(userAgent)
        ? "Firefox"
        : /Safari\//.test(userAgent)
          ? "Safari"
          : "ブラウザ";
  return `${os}（${browser}）`;
}

export async function sendLoginNotification(userId: string, userAgent: string | null) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) return;
  await sendLoginNotificationEmail(user.email, user.name, {
    at: formatJstDateTime(new Date()),
    device: describeDevice(userAgent),
    accountUrl: absoluteUrl("/account"),
  });
}

export async function changePassword(userId: string, currentPassword: string, newPassword: string) {
  await assertCurrentPassword(userId, currentPassword);

  const passwordHash = await bcrypt.hash(newPassword, 12);
  // パスワードを変えたら、今の端末も含めてすべての端末をログアウトさせる
  await prisma.user.update({
    where: { id: userId },
    data: { passwordHash, ...NO_PENDING_PASSWORD, sessionVersion: { increment: 1 } },
  });
  await revokePasswordResetLinks(userId);
  await revokeDeviceAccess(userId);
}

// パスワード未設定の人が、アカウント設定から初めてパスワードを設定する
// 場合専用 — 照合すべき「現在のパスワード」が存在しないのでchangePassword
// とは別関数にする。既にパスワードがある場合は（画面上は出さない想定だが
// 念のため）弾く。
export async function setInitialPassword(userId: string, newPassword: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  if (user.passwordHash) throw new Error("password_already_set");

  const passwordHash = await bcrypt.hash(newPassword, 12);
  await prisma.user.update({ where: { id: userId }, data: { passwordHash, ...NO_PENDING_PASSWORD } });
  await revokePasswordResetLinks(userId);
}

// 設定済みのパスワードを削除し、マジックリンクのみでログインする状態に
// 戻す。本人確認のため現在のパスワードを要求する。
export async function removePassword(userId: string, currentPassword: string) {
  await assertCurrentPassword(userId, currentPassword);

  await prisma.user.update({ where: { id: userId }, data: { passwordHash: null, ...NO_PENDING_PASSWORD } });
  await revokePasswordResetLinks(userId);
}

export async function requestEmailChange(userId: string, newEmail: string, currentPassword: string) {
  const user = await assertCurrentPassword(userId, currentPassword);

  const normalizedEmail = newEmail.toLowerCase().trim();
  const existing = await prisma.user.findUnique({ where: { email: normalizedEmail } });
  if (existing) throw new Error("email_already_in_use");

  if (await wasRecentlySent(userId, "EMAIL_CHANGE", normalizedEmail)) return;
  // 打ち間違えて申し込み直した時は、前の宛先のリンクを使えなくする
  await prisma.accountActionToken.updateMany({
    where: { userId, kind: "EMAIL_CHANGE", usedAt: null },
    data: { usedAt: new Date() },
  });

  const token = generateToken();
  await prisma.accountActionToken.create({
    data: {
      tokenHash: hashToken(token),
      kind: "EMAIL_CHANGE",
      userId,
      newEmail: normalizedEmail,
      expiresAt: new Date(Date.now() + TOKEN_TTL_MS),
    },
  });

  await sendEmailChangeConfirmation(normalizedEmail, user.name, absoluteUrl(`/confirm-email-change/${token}`));
}

// 確定の画面に出す、変更後のアドレス（無効・期限切れならnull）
export async function peekEmailChange(token: string) {
  return consumeToken(token, "EMAIL_CHANGE").then((record) => record.newEmail, () => null);
}

export async function confirmEmailChange(token: string) {
  const record = await consumeToken(token, "EMAIL_CHANGE");
  if (!record.newEmail || !record.userId) throw new Error("invalid_or_expired_token");

  // 発行から確定までの間に別の人がそのアドレスで登録している可能性がある
  // ため、確定直前にもう一度重複チェックする。
  const existing = await prisma.user.findUnique({ where: { email: record.newEmail } });
  if (existing) throw new Error("email_already_in_use");

  // 前のアドレスに届いているリンク（ログイン・お知らせのボタン・再設定）は、全部使えなくする
  const userId = record.userId;
  // 再設定から24時間たっているパスワードは、先に切り替えておく（まだの申し込みだけを取り消す）
  const before = await applyDuePendingPassword(userId);
  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { email: record.newEmail, ...NO_PENDING_PASSWORD } }),
    prisma.accountActionToken.updateMany({ where: { userId, usedAt: null, kind: { not: "APPROVE_WORK_REPORT" } }, data: { usedAt: new Date() } }),
    prisma.accountActionToken.deleteMany({ where: { userId, kind: "EMAIL_LOGIN" } }),
  ]);
  try {
    await sendEmailChangedNotice(before.email, before.name, LEGAL_OPERATOR.email);
  } catch (error) {
    console.error("[email-changed-notice] 送信に失敗しました", error);
  }
}

// --- マジックリンク（登録確認・パスワードレスログイン） ---------------------

// 新規登録: 名前・メールだけで仮のUserを作り（passwordHash:null、
// emailVerified:false）、確認メールを送る。既に同じメールで「確認待ちの
// まま」のユーザーがいる場合は新規作成せず、そのユーザーへ再送する扱いに
// する（リンクの有効期限切れ・メール見逃しからの再登録を同じ画面で救う）。
// 既に確認済み（emailVerified:true）のメールは通常どおり重複エラーにする。
export async function registerPendingUser(params: { name: string; email: string }) {
  const normalizedEmail = params.email.toLowerCase().trim();
  const existing = await prisma.user.findUnique({ where: { email: normalizedEmail } });
  if (existing?.emailVerified) {
    throw new Error("email_already_registered");
  }

  // 「確認メールを送信する」を押した時点で利用規約・プライバシーポリシーに同意したものとして、版と日時を残す
  const terms = { termsAcceptedVersion: LEGAL_VERSION, termsAcceptedAt: new Date() };
  const user = existing
    ? await prisma.user.update({ where: { id: existing.id }, data: { name: params.name, ...terms } })
    : await prisma.user.create({
        data: { name: params.name, email: normalizedEmail, passwordHash: null, emailVerified: false, ...terms },
      });
  return user;
}

export async function sendRegistrationMagicLink(userId: string, inviteToken?: string) {
  if (await wasRecentlySent(userId, "MAGIC_LINK")) {
    // 送ったばかりのメールをそのまま使う。普通に登録した直後に招待URLから登録し直した人が、
    // 招待の無いリンクで会社を作る画面へ行かないように、行き先だけ新しい方に合わせる
    await prisma.accountActionToken.updateMany({
      where: { userId, kind: "MAGIC_LINK", usedAt: null, codeHash: null, redirectTo: null },
      data: { inviteToken: inviteToken || null },
    });
    return;
  }

  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  const token = generateToken();
  await prisma.accountActionToken.create({
    data: {
      tokenHash: hashToken(token),
      kind: "MAGIC_LINK",
      userId,
      inviteToken: inviteToken || null,
      expiresAt: new Date(Date.now() + MAGIC_LINK_TTL_MS),
    },
  });

  await sendRegistrationConfirmEmail(user.email, user.name, absoluteUrl(`/magic-link/${token}`));
}

// アカウントがある人が会社として申し込んだ時の、登録用URL。開くとログインして、会社を作る画面へ進む
export async function sendCompanyApplicationMagicLink(userId: string, redirectTo: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  const token = generateToken();
  await prisma.accountActionToken.create({
    data: {
      tokenHash: hashToken(token),
      kind: "MAGIC_LINK",
      userId,
      redirectTo,
      expiresAt: new Date(Date.now() + MAGIC_LINK_TTL_MS),
    },
  });
  await sendCompanyApplicationEmail(user.email, user.name, absoluteUrl(`/magic-link/${token}`));
}

// ログイン用マジックリンクの申請。メールアドレスの存在有無を外部に漏らさない
// よう、呼び出し側は常に同じ案内文を表示する。
export async function sendLoginMagicLink(email: string, redirectTo?: string) {
  const user = await prisma.user.findUnique({ where: { email: email.toLowerCase().trim() } });
  if (!user) return;
  // パスワードを設定している人にもリンクを送る（パスワードはリンクを開いた後の2段階目で入れる）
  if (await wasRecentlySent(user.id, "MAGIC_LINK")) return;

  const token = generateToken();
  const tokenHash = hashToken(token);
  // ホーム画面に追加したアプリではメールのリンクがブラウザで開いてしまうため、
  // 同じメールに6桁のコードも載せ、アプリではコードを入れてログインできるようにする
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await prisma.accountActionToken.create({
    data: {
      tokenHash,
      kind: "MAGIC_LINK",
      userId: user.id,
      redirectTo: safeRedirectPath(redirectTo) ?? null,
      codeHash: hashLoginCode(code, tokenHash),
      expiresAt: new Date(Date.now() + LOGIN_MAGIC_LINK_TTL_MS),
    },
  });

  await sendLoginMagicLinkEmail(user.email, user.name, absoluteUrl(`/magic-link/${token}`), code);
}

const MAX_LOGIN_CODE_FAILURES_PER_DAY = 20;
const CODE_LOGIN_HANDOFF_TTL_MS = 2 * 60 * 1000;

function hashLoginCode(code: string, tokenHash: string) {
  return hashToken(`${code}:${tokenHash}`);
}

export type LoginCodeResult =
  | { status: "ok"; magicLinkToken: string }
  | { status: "wrong"; remaining: number }
  | { status: "locked" }
  | { status: "invalid" };

// メールに届いた6桁のコードを確かめる。合っていれば、メールのリンクを開いたのと
// 同じ扱いにするため、その場限りのリンク用トークンを作って返す（呼び出し側は
// リンクと同じ処理でログイン・パスワード入力へ進める）。間違いが5回続いたら
// そのコードは使えなくする。メールアドレスの有無は外に漏らさない。
// 新しいコードを送り直しながら試し続けられないよう、1人あたり24時間に間違えられる回数にも上限を置く
// （上限に達しても、メールのリンクからはログインできる）。同時に何本も送って上限をすり抜けられない
// よう、同じ人の確認は1件ずつ順番に行う。
export async function verifyLoginCode(email: string, code: string): Promise<LoginCodeResult> {
  const user = await prisma.user.findUnique({ where: { email: email.toLowerCase().trim() }, select: { id: true } });
  if (!user || !/^\d{6}$/.test(code)) return { status: "invalid" };
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('login-code:' || ${user.id}))`;
    const recent = await tx.accountActionToken.aggregate({
      where: { userId: user.id, kind: "MAGIC_LINK", createdAt: { gt: new Date(Date.now() - 24 * 60 * 60 * 1000) } },
      _sum: { codeAttempts: true },
    });
    if ((recent._sum.codeAttempts ?? 0) >= MAX_LOGIN_CODE_FAILURES_PER_DAY) return { status: "locked" };

    const record = await tx.accountActionToken.findFirst({
      where: {
        userId: user.id,
        kind: "MAGIC_LINK",
        codeHash: { not: null },
        usedAt: null,
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: "desc" },
    });
    if (!record || !record.codeHash || record.codeAttempts >= MAX_LOGIN_CODE_ATTEMPTS) return { status: "invalid" };

    const expected = Buffer.from(record.codeHash);
    const actual = Buffer.from(hashLoginCode(code, record.tokenHash));
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      const updated = await tx.accountActionToken.update({
        where: { id: record.id },
        data: { codeAttempts: { increment: 1 } },
      });
      const remaining = MAX_LOGIN_CODE_ATTEMPTS - updated.codeAttempts;
      return remaining > 0 ? { status: "wrong", remaining } : { status: "invalid" };
    }

    const handoff = generateToken();
    await tx.accountActionToken.update({ where: { id: record.id }, data: { usedAt: new Date() } });
    await tx.accountActionToken.create({
      data: {
        tokenHash: hashToken(handoff),
        kind: "MAGIC_LINK",
        userId: user.id,
        redirectTo: record.redirectTo,
        inviteToken: record.inviteToken,
        expiresAt: new Date(Date.now() + CODE_LOGIN_HANDOFF_TTL_MS),
      },
    });
    return { status: "ok", magicLinkToken: handoff };
  });
}

// auth.tsの"magic-link" Credentialsプロバイダからのみ呼ばれる —
// トークン自体をここで検証・消費する（単なるuserIdの受け渡しにすると
// /api/auth/callback/magic-linkへ誰でも直接POSTしてなりすませてしまう）。
export async function consumeMagicLinkForSignIn(token: string) {
  const record = await consumeToken(token, "MAGIC_LINK");
  if (!record.userId) throw new Error("invalid_or_expired_token");
  // パスワードを設定している人は、リンクだけではログインさせない（2段階目を
  // 飛ばして/api/auth/callback/magic-linkへ直接送られても通さない）
  if (await needsPasswordStep(record.userId)) throw new Error("password_step_required");

  const [user] = await prisma.$transaction([
    prisma.user.update({ where: { id: record.userId }, data: { emailVerified: true } }),
    prisma.accountActionToken.update({ where: { id: record.id }, data: { usedAt: new Date() } }),
  ]);
  return user;
}

// 確認リンクを踏んだ後の行き先判定（招待フローへ進むか、どのユーザーか）
// に使う。signIn()自体は検証後のユーザー情報を呼び出し元へ返さないため、
// 消費前にトークン行をtokenHashで直接読んで取り出す（実際の検証・消費は
// authorize内のconsumeMagicLinkForSignInが別途行う）。
export async function peekMagicLinkToken(token: string) {
  const record = await prisma.accountActionToken.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!record || record.kind !== "MAGIC_LINK" || !record.userId) return null;
  return { userId: record.userId, inviteToken: record.inviteToken, redirectTo: record.redirectTo };
}

// --- パスワード（ログインの2段階目） ----------------------------------------

// パスワードを設定している人は、メールのリンクを開いた後にパスワードも必要
export async function needsPasswordStep(userId: string) {
  const user = await applyDuePendingPassword(userId);
  return Boolean(user.passwordHash);
}

// メールのリンクを使い切り、パスワード入力用の短時間だけ有効なトークンを作る
// （ここではまだログインさせない）
export async function startPasswordStep(magicLinkToken: string) {
  const record = await consumeToken(magicLinkToken, "MAGIC_LINK");
  if (!record.userId) throw new Error("invalid_or_expired_token");
  const stepToken = generateToken();
  await prisma.$transaction([
    prisma.user.update({ where: { id: record.userId }, data: { emailVerified: true } }),
    prisma.accountActionToken.update({ where: { id: record.id }, data: { usedAt: new Date() } }),
    prisma.accountActionToken.create({
      data: {
        tokenHash: hashToken(stepToken),
        kind: "LOGIN_PASSWORD_STEP",
        userId: record.userId,
        inviteToken: record.inviteToken,
        redirectTo: record.redirectTo,
        expiresAt: new Date(Date.now() + PASSWORD_STEP_TTL_MS),
      },
    }),
  ]);
  return stepToken;
}

export type PasswordStepResult =
  | { status: "ok" }
  | { status: "wrong"; remaining: number }
  | { status: "locked"; until: Date }
  | { status: "expired" };

type PasswordCheck = { status: "ok" } | { status: "wrong"; remaining: number } | { status: "locked"; until: Date };

// パスワードが合っているか。続けて間違えたらしばらくロックする（ログインとアカウント設定で、同じ回数を数える）
async function tryPassword(
  user: { id: string; passwordLockedUntil: Date | null },
  passwordHash: string,
  password: string,
): Promise<PasswordCheck> {
  if (user.passwordLockedUntil && user.passwordLockedUntil > new Date()) {
    return { status: "locked", until: user.passwordLockedUntil };
  }
  // 同時に何本も送って回数の上限をすり抜けられないよう、確かめる前に1回分を数えておく
  const reserved = await prisma.user.updateMany({
    where: { id: user.id, failedPasswordAttempts: { lt: MAX_PASSWORD_ATTEMPTS } },
    data: { failedPasswordAttempts: { increment: 1 } },
  });
  if (reserved.count > 0 && (await bcrypt.compare(password, passwordHash))) {
    await prisma.user.update({ where: { id: user.id }, data: { failedPasswordAttempts: 0, passwordLockedUntil: null } });
    return { status: "ok" };
  }
  const { failedPasswordAttempts: attempts } = await prisma.user.findUniqueOrThrow({
    where: { id: user.id },
    select: { failedPasswordAttempts: true },
  });
  if (reserved.count === 0 || attempts >= MAX_PASSWORD_ATTEMPTS) {
    const until = new Date(Date.now() + PASSWORD_LOCK_MS);
    await prisma.user.update({ where: { id: user.id }, data: { failedPasswordAttempts: 0, passwordLockedUntil: until } });
    return { status: "locked", until };
  }
  return { status: "wrong", remaining: MAX_PASSWORD_ATTEMPTS - attempts };
}

// アカウント設定で、今のパスワードを確かめる
async function assertCurrentPassword(userId: string, password: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  // 再設定から24時間たっていれば、まだログインし直していなくても、新しい方が今のパスワード
  const due = user.pendingPasswordHash && user.pendingPasswordEffectiveAt && user.pendingPasswordEffectiveAt <= new Date();
  const passwordHash = due ? user.pendingPasswordHash : user.passwordHash;
  if (!passwordHash) throw new Error("no_password_set");
  const checked = await tryPassword(user, passwordHash, password);
  if (checked.status === "locked") throw new Error("password_locked");
  if (checked.status === "wrong") throw new Error("incorrect_current_password");
  return user;
}

// パスワードを確かめる。続けて間違えたらしばらくロックする。合っていれば
// トークンに確認済みの印を付ける（実際のログインはconsumeVerifiedPasswordStepで行う）。
export async function verifyPasswordStep(stepToken: string, password: string): Promise<PasswordStepResult> {
  const record = await prisma.accountActionToken.findUnique({ where: { tokenHash: hashToken(stepToken) } });
  if (!record || record.kind !== "LOGIN_PASSWORD_STEP" || record.usedAt || record.expiresAt < new Date() || !record.userId) {
    return { status: "expired" };
  }
  const user = await applyDuePendingPassword(record.userId);
  if (!user.passwordHash) return { status: "expired" };
  const checked = await tryPassword(user, user.passwordHash, password);
  if (checked.status !== "ok") return checked;

  await prisma.accountActionToken.update({ where: { id: record.id }, data: { verifiedAt: new Date() } });
  return { status: "ok" };
}

// auth.tsの"password-step"プロバイダからのみ呼ばれる。パスワード確認済みの
// トークンだけを受け付けて使い切る（パスワード無しでここへ直接来ても通さない）。
export async function consumeVerifiedPasswordStep(stepToken: string) {
  const record = await prisma.accountActionToken.findUnique({ where: { tokenHash: hashToken(stepToken) } });
  if (
    !record ||
    record.kind !== "LOGIN_PASSWORD_STEP" ||
    record.usedAt ||
    record.expiresAt < new Date() ||
    !record.verifiedAt ||
    record.verifiedAt.getTime() < Date.now() - PASSWORD_STEP_VERIFIED_TTL_MS ||
    !record.userId
  ) {
    throw new Error("invalid_or_expired_token");
  }
  await prisma.accountActionToken.update({ where: { id: record.id }, data: { usedAt: new Date() } });
  return prisma.user.findUniqueOrThrow({ where: { id: record.userId } });
}

// パスワード入力画面の表示と、ログイン後の行き先判定に使う
export async function peekPasswordStep(stepToken: string) {
  const record = await prisma.accountActionToken.findUnique({ where: { tokenHash: hashToken(stepToken) } });
  if (!record || record.kind !== "LOGIN_PASSWORD_STEP" || record.usedAt || record.expiresAt < new Date() || !record.userId) {
    return null;
  }
  return { userId: record.userId, inviteToken: record.inviteToken, redirectTo: record.redirectTo };
}

// --- お知らせメールのボタン（ログイン済みで開く） -------------------------------
// ホーム画面に追加したアプリとブラウザ（Safari・メールアプリ内）はログイン状態が別なので、
// メールのボタンを押すと毎回ログインを求められてしまう。宛先本人専用の鍵をボタンに付け、
// 押したらそのままログインして目的の画面を開く。24時間有効で、期限内は何度でも使える
// （メールのセキュリティスキャナが先に開いても使えなくならないように）。パスワードの確認は
// 飛ばす。すべての端末からログアウト・パスワード変更をしたら、出してある鍵は全部無効にする。
const EMAIL_LOGIN_TTL_MS = 24 * 60 * 60 * 1000;

export async function createEmailLoginUrl(userId: string, path: string) {
  if (!path.startsWith("/") || path.startsWith("//")) throw new Error("invalid_path");
  const token = generateToken();
  await prisma.accountActionToken.create({
    data: {
      tokenHash: hashToken(token),
      kind: "EMAIL_LOGIN",
      userId,
      redirectTo: path,
      expiresAt: new Date(Date.now() + EMAIL_LOGIN_TTL_MS),
    },
  });
  return absoluteUrl(`/email-login/${token}`);
}

// 鍵が有効なら宛先の本人と行き先を返す（期限切れ・無効ならnull）。
export async function findEmailLoginToken(token: string) {
  const record = await prisma.accountActionToken.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: true },
  });
  if (!record || record.kind !== "EMAIL_LOGIN" || !record.user || record.expiresAt < new Date()) return null;
  if (record.user.isProxy) return null;
  return { user: record.user, redirectTo: record.redirectTo ?? "/home" };
}

// 行き先だけ（期限切れでも、ログイン画面からその画面へ戻すのに使う）
export async function peekEmailLoginRedirect(token: string) {
  const record = await prisma.accountActionToken.findUnique({ where: { tokenHash: hashToken(token) } });
  return record?.kind === "EMAIL_LOGIN" ? record.redirectTo : null;
}

// すべての端末を締め出す時に、お知らせメールの鍵と、端末へのプッシュ通知も止める
// （通知をオンにしたままの端末は、次にログインした時に戻る）
async function revokeDeviceAccess(userId: string) {
  await prisma.$transaction([
    prisma.accountActionToken.deleteMany({ where: { userId, kind: "EMAIL_LOGIN" } }),
    prisma.pushSubscription.deleteMany({ where: { userId } }),
  ]);
}
