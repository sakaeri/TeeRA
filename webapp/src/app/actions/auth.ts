"use server";

import { joinPersonName } from "@/lib/personName";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth, signIn, signOut } from "@/auth";
import { prisma } from "@/lib/prisma";
import {
  RegisterSchema,
  CompanyApplicationSchema,
  CreateCompanySchema,
  ForgotPasswordSchema,
  ResetPasswordSchema,
  RequestMagicLinkSchema,
} from "@/lib/validation/auth";
import { verifySession, getActiveMembership, ACTIVE_COMPANY_COOKIE } from "@/lib/auth/session";
import { redeemInvite, lookupInvite, redeemCompanyRelationshipInvite } from "@/lib/domain/invites";
import {
  createCompanyApplication,
  findCompanySignupGrant,
  findSharedSignupCode,
  revokeCompanySignup,
  setUserSignupCode,
} from "@/lib/domain/signupCodes";
import { safeRedirectPath } from "@/lib/safeRedirect";
import { deleteOwnCompany } from "@/lib/domain/companyDeletion";
import {
  requestPasswordReset,
  resetPassword,
  registerPendingUser,
  sendRegistrationMagicLink,
  sendCompanyApplicationMagicLink,
  sendLoginMagicLink,
  peekMagicLinkToken,
  needsPasswordStep,
  startPasswordStep,
  verifyPasswordStep,
  peekPasswordStep,
  sendLoginNotification,
  cancelPasswordResetByToken,
  verifyLoginCode,
} from "@/lib/domain/accountSecurity";

export type FormState =
  | { errors?: Record<string, string[]>; message?: string }
  | undefined;

export async function registerAction(
  _state: FormState,
  formData: FormData,
): Promise<FormState> {
  const parsed = RegisterSchema.safeParse({
    name: joinPersonName({ familyName: formData.get("familyName"), givenName: formData.get("givenName") }),
    email: formData.get("email"),
  });
  const inviteToken = formText(formData, "inviteToken");
  const requestedCode = inviteToken ? undefined : formText(formData, "signupCode");
  const sharedCode = await findSharedSignupCode(requestedCode);
  if (requestedCode && !sharedCode) {
    return { message: "この登録用URLは、今は使えません。URLを渡された方にお問い合わせください。" };
  }
  // 招待も登録用URLも無い人は、会社としての申し込み（会社名・電話番号が必須）
  const application = inviteToken || sharedCode ? null : parseCompanyApplication(formData);
  if (!parsed.success || application?.success === false) {
    return {
      errors: {
        ...(parsed.success ? {} : z_flatten(parsed)),
        ...(application?.success === false ? z_flatten(application) : {}),
      },
    };
  }

  let user;
  try {
    user = await registerPendingUser(parsed.data);
  } catch (error) {
    if (error instanceof Error && error.message === "email_already_registered") {
      return { errors: { email: ["このメールアドレスは既に登録されています。"], alreadyRegistered: ["1"] } };
    }
    throw error;
  }

  // 会社を作ってよい人かどうかは、最後に登録した時の入口で決まる（招待URLからなら作れない）
  const ownCode = application ? await createCompanyApplication(user.id, application.data) : null;
  await setUserSignupCode(user.id, (ownCode ?? sharedCode)?.id ?? null);

  await sendRegistrationMagicLink(user.id, inviteToken);
  return { message: "sent" };
}

// もうアカウントがあって、どこの会社にも入っていない人が、会社として申し込む
export async function applyForCompanyAction(_state: FormState, formData: FormData): Promise<FormState> {
  const { userId } = await verifySession();
  if (await prisma.companyMembership.findFirst({ where: { userId } })) redirect("/home");
  const parsed = parseCompanyApplication(formData);
  if (!parsed.success) return { errors: z_flatten(parsed) };

  const created = await createCompanyApplication(userId, parsed.data);
  await sendCompanyApplicationMagicLink(userId, `/register/company?code=${created.code}`);
  return { message: "sent" };
}

function parseCompanyApplication(formData: FormData) {
  return CompanyApplicationSchema.safeParse({
    companyName: formData.get("companyName"),
    phoneNumber: formData.get("phoneNumber"),
    jobTitle: formData.get("jobTitle"),
  });
}

function formText(formData: FormData, key: string) {
  const value = formData.get(key);
  return typeof value === "string" && value ? value : undefined;
}

// マジックリンク確認ページから呼ばれる（新規登録の確認・パスワードレス
// ログインの両方で共通）。トークンを検証してログイン状態にした上で、
// 招待経由の登録だった場合は元の招待フローへ、それ以外は本人の所属状況
// から行き先を判断する（会社未所属＝新規登録なら会社作成画面、既に
// 所属済み＝ただのログインなら/homeへ、という形で用途を区別する）。
// パスワードを設定している人は、ここではまだログインさせずにパスワード
// 入力（2段階目）へ進める。
export async function confirmMagicLinkAction(token: string) {
  await completeMagicLinkLogin(token);
}

// ログイン画面で、メールに届いた6桁のコードを入れたとき（ホーム画面に追加した
// アプリ用。リンクだとブラウザで開いてしまうため）。合っていればリンクを開いたのと
// 同じ流れ（パスワードを設定している人はパスワード入力へ）に進む。
export async function loginWithCodeAction(_state: FormState, formData: FormData): Promise<FormState> {
  const email = formData.get("email");
  const code = typeof formData.get("code") === "string" ? String(formData.get("code")).replace(/\s/g, "") : "";
  if (typeof email !== "string" || !email) return { message: "メールアドレスを入力し直してください。" };
  if (!/^\d{6}$/.test(code)) return { errors: { code: ["6桁の数字を入力してください。"] } };

  const result = await verifyLoginCode(email, code);
  if (result.status === "wrong") {
    return { message: `コードが正しくありません（あと${result.remaining}回間違えると、このコードは使えなくなります）。` };
  }
  if (result.status === "locked") {
    return { message: "コードの間違いが続いたため、しばらくコードではログインできません。届いたメールのリンクを開いてログインしてください。" };
  }
  if (result.status === "invalid") {
    return { message: "コードが無効か、有効期限（15分）が切れています。もう一度ログイン用のメールを受け取ってください。" };
  }
  return completeMagicLinkLogin(result.magicLinkToken);
}

// メールのリンク・ログインコードの共通の続き（ログイン、またはパスワード入力へ進む。必ず別の画面へ移る）
async function completeMagicLinkLogin(token: string) {
  const peeked = await peekMagicLinkToken(token);
  if (!peeked) {
    redirect("/login?magicLink=error");
  }
  const { userId, inviteToken, redirectTo } = peeked;

  if (await needsPasswordStep(userId)) {
    let stepToken: string;
    try {
      stepToken = await startPasswordStep(token);
    } catch {
      redirect("/login?magicLink=error");
    }
    redirect(`/login/password/${stepToken}`);
  }

  const wasVerified = (await prisma.user.findUnique({ where: { id: userId }, select: { emailVerified: true } }))
    ?.emailVerified;
  try {
    await signIn("magic-link", { token, redirect: false });
  } catch {
    redirect("/login?magicLink=error");
  }
  // 新規登録の確認（初めてのログイン）では知らせない
  if (wasVerified) await notifyLogin(userId);

  return redirectAfterLogin({ userId, inviteToken, redirectTo });
}

// パスワード入力画面（2段階目）から呼ばれる
export async function loginPasswordStepAction(
  stepToken: string,
  _state: FormState,
  formData: FormData,
): Promise<FormState> {
  const password = formData.get("password");
  if (typeof password !== "string" || !password) {
    return { errors: { password: ["パスワードを入力してください。"] } };
  }
  const peeked = await peekPasswordStep(stepToken);
  if (!peeked) return { message: "expired" };

  const result = await verifyPasswordStep(stepToken, password);
  if (result.status === "expired") return { message: "expired" };
  if (result.status === "locked") {
    const minutes = Math.max(1, Math.ceil((result.until.getTime() - Date.now()) / 60000));
    return { message: `パスワードを続けて間違えたため、ロックしています。${minutes}分後にもう一度お試しください。` };
  }
  if (result.status === "wrong") {
    return { message: `パスワードが正しくありません（あと${result.remaining}回間違えると15分間ロックされます）。` };
  }

  try {
    await signIn("password-step", { token: stepToken, redirect: false });
  } catch {
    return { message: "expired" };
  }
  await notifyLogin(peeked.userId);
  await redirectAfterLogin(peeked);
}

// お知らせメールが送れなくても、ログイン自体は止めない
async function notifyLogin(userId: string) {
  try {
    const userAgent = (await headers()).get("user-agent");
    await sendLoginNotification(userId, userAgent);
  } catch (error) {
    console.error("[login-notification] 送信に失敗しました", error);
  }
}

async function redirectAfterLogin({
  userId,
  inviteToken,
  redirectTo,
}: {
  userId: string;
  inviteToken: string | null;
  redirectTo: string | null;
}): Promise<never> {
  // 直す前に出したリンクもあるので、使う時にも確かめる
  const safePath = safeRedirectPath(redirectTo);
  if (safePath) redirect(safePath);

  if (inviteToken) {
    // CLIENT_UPGRADE/AGENCY_UPGRADE招待は会社同士を結びつけるものなので、
    // 受け取る側にも自社が必要 — 先に会社登録へ回し、完了後にこの招待へ戻す。
    const lookup = await lookupInvite(inviteToken);
    if (
      lookup.status === "valid" &&
      (lookup.invite.kind === "CLIENT_UPGRADE" || lookup.invite.kind === "AGENCY_UPGRADE")
    ) {
      redirect(`/register/company?invite=${inviteToken}`);
    }
    redirect(`/invite/${inviteToken}`);
  }

  const existingMembership = await prisma.companyMembership.findFirst({ where: { userId } });
  redirect(existingMembership ? "/home" : "/register/company");
}

// ログイン画面の「メールでログインリンクを受け取る」用。メールアドレスの
// 存在有無を外に漏らさないため、常に同じ成功表示を返す。
export async function requestLoginMagicLinkAction(
  _state: FormState,
  formData: FormData,
): Promise<FormState> {
  const parsed = RequestMagicLinkSchema.safeParse({ email: formData.get("email") });
  if (!parsed.success) {
    return { errors: z_flatten(parsed) };
  }

  await sendLoginMagicLink(parsed.data.email, safeRedirectPath(formData.get("from")));
  return { message: "sent" };
}

export async function logoutAction(pushEndpoint?: string) {
  const session = await auth();
  if (session?.user?.id && typeof pushEndpoint === "string") {
    await prisma.pushSubscription.deleteMany({ where: { endpoint: pushEndpoint, userId: session.user.id } });
  }
  await signOut({ redirect: false });
  redirect("/login");
}

// メールアドレスの存在有無を外部に漏らさないため、見つかった/見つからない
// どちらでも同じ成功メッセージを返す（呼び出し元のフォームはこの結果を
// 常に「送信しました」として表示する）。
export async function requestPasswordResetAction(
  _state: FormState,
  formData: FormData,
): Promise<FormState> {
  const parsed = ForgotPasswordSchema.safeParse({ email: formData.get("email") });
  if (!parsed.success) {
    return { errors: z_flatten(parsed) };
  }

  await requestPasswordReset(parsed.data.email);
  return { message: "sent" };
}

export async function resetPasswordAction(
  token: string,
  _state: FormState,
  formData: FormData,
): Promise<FormState> {
  const parsed = ResetPasswordSchema.safeParse({ password: formData.get("password") });
  if (!parsed.success) {
    return { errors: z_flatten(parsed) };
  }

  try {
    await resetPassword(token, parsed.data.password);
  } catch {
    return { message: "invalid_or_expired_token" };
  }

  // 新しいパスワードは24時間後に有効になる（それまでは元のパスワードのまま）
  return { message: "scheduled" };
}

// メールの「再設定を取り消す」リンク先のボタンから
export async function cancelPasswordResetAction(token: string): Promise<FormState> {
  try {
    await cancelPasswordResetByToken(token);
  } catch {
    return { message: "invalid_or_expired_token" };
  }
  return { message: "cancelled" };
}

// 「今どの会社として動いているか」を選び直す（複数社所属時の切替）。
// このuserIdが本当にその会社に所属しているかをDBで確認してからでないと
// Cookieを立てない（改ざん対策というよりは、単純に存在しない/退会済みの
// 会社を指してしまわないための整合性チェック）。
export async function setActiveCompanyAction(companyId: string) {
  const { userId } = await verifySession();
  const membership = await prisma.companyMembership.findFirst({ where: { userId, companyId } });
  if (!membership) throw new Error("forbidden");

  const store = await cookies();
  store.set(ACTIVE_COMPANY_COOKIE, companyId, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
  });

  redirect(membership.role === "STAFF" ? "/staff" : "/company");
}

export async function createCompanyAction(
  _state: FormState,
  formData: FormData,
): Promise<FormState> {
  const { userId } = await verifySession();

  const existing = await prisma.companyMembership.findFirst({
    where: { userId },
  });
  if (existing) {
    redirect("/home");
  }

  const parsed = CreateCompanySchema.safeParse({ name: formData.get("name") });
  if (!parsed.success) {
    return { errors: z_flatten(parsed) };
  }

  // 画面を通さずに送られても、申込コードか取引先からの招待が無ければ作らせない
  const grant = await findCompanySignupGrant(userId, {
    code: formText(formData, "signupCode"),
    inviteToken: formText(formData, "invite"),
  });
  if (!grant) redirect("/register/company");

  // 通知用メールアドレスは作成者のメアドを初期値にしておく（空のままだと
  // アプリの存在に気づく前に通知が一切届かず離脱しやすいため）。あくまで
  // 初期値なので、不要なら設定画面から空に変更できる。
  const creator = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  const company = await prisma.company.create({
    data: {
      name: parsed.data.name,
      notificationEmail: creator.email,
      phoneNumber: grant.phoneNumber,
      signupCodeId: grant.signupCodeId,
    },
  });
  await prisma.companyMembership.create({
    data: { userId, companyId: company.id, role: "COMPANY_ADMIN" },
  });

  const inviteToken = formData.get("invite");
  if (typeof inviteToken === "string" && inviteToken.length > 0) {
    redirect(`/invite/${inviteToken}`);
  }

  redirect("/company");
}

export async function redeemInviteAction(token: string) {
  const { userId } = await verifySession();

  try {
    await redeemInvite(token, userId);
  } catch (error) {
    const messageKey = error instanceof Error ? error.message : "unknown";
    redirect(`/invite/${token}?error=${messageKey}`);
  }

  redirect("/home");
}

// CLIENT_UPGRADE / AGENCY_UPGRADE: ログイン中ユーザーが管理者/編集者として
// 所属する自社を、この招待の相手側企業として結びつける。複数社所属時は
// 「今どの会社として動いているか」（アクティブ会社、/invite/[token]/page.tsxの
// 表示と同じ解決方法）を使う — ここだけ別の会社を勝手に選ばないようにする。
export async function redeemCompanyRelationshipInviteAction(token: string) {
  const { userId } = await verifySession();

  const membership = await getActiveMembership(userId);
  if (!membership) {
    redirect(`/register/company?invite=${token}`);
  }
  if (membership.role === "STAFF") {
    redirect(`/invite/${token}?error=requires_admin`);
  }

  try {
    await redeemCompanyRelationshipInvite(token, membership.companyId);
  } catch (error) {
    const messageKey = error instanceof Error ? error.message : "unknown";
    redirect(`/invite/${token}?error=${messageKey}`);
  }

  redirect("/company/roster");
}

function z_flatten(
  parsed: { success: false; error: { flatten: () => { fieldErrors: Record<string, string[] | undefined> } } },
) {
  const flat = parsed.error.flatten().fieldErrors;
  const out: Record<string, string[]> = {};
  for (const key of Object.keys(flat)) {
    const value = flat[key];
    if (value) out[key] = value;
  }
  return out;
}

// 間違えて作った会社を、作った本人が消す（まだ何も使っていない会社だけ）。
// 消したあとは、残っている会社（スタッフとして入っている会社など）へ移る
export async function deleteOwnCompanyAction() {
  const { userId } = await verifySession();
  const membership = await getActiveMembership(userId);
  if (!membership) throw new Error("forbidden");
  try {
    await deleteOwnCompany(membership.companyId, userId);
  } catch (error) {
    if (error instanceof Error && error.message === "not_deletable") {
      return { error: "この会社は使われているため削除できません。" };
    }
    throw error;
  }
  await revokeCompanySignup(userId);
  const store = await cookies();
  const rest = await prisma.companyMembership.findMany({ where: { userId }, select: { companyId: true, role: true } });
  if (rest.length > 0) {
    // 残っている会社を次から開く会社にする（スタッフとして入っている会社を優先）
    const next = rest.find((m) => m.role === "STAFF") ?? rest[0];
    store.set(ACTIVE_COMPANY_COOKIE, next.companyId, { httpOnly: true, sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 365 });
    redirect(next.role === "STAFF" ? "/staff" : "/company");
  }
  store.delete(ACTIVE_COMPANY_COOKIE);
  redirect("/register/company");
}
