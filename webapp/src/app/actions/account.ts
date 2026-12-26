"use server";

import { joinPersonName, type PersonNameInput } from "@/lib/personName";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { signOut } from "@/auth";
import { verifySession } from "@/lib/auth/session";
import { prisma } from "@/lib/prisma";
import {
  ChangePasswordSchema,
  ChangeEmailSchema,
  SetInitialPasswordSchema,
  RemovePasswordSchema,
} from "@/lib/validation/auth";
import {
  changePassword,
  requestEmailChange,
  confirmEmailChange,
  setInitialPassword,
  removePassword,
  logoutAllDevices,
  cancelPendingPasswordReset,
} from "@/lib/domain/accountSecurity";
import type { FormState } from "@/app/actions/auth";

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

function currentPasswordMessage(error: unknown) {
  return error instanceof Error && error.message === "password_locked"
    ? "パスワードを続けて間違えたため、ロックしています。15分ほどたってからお試しください。"
    : "現在のパスワードが正しくありません。";
}

export async function changePasswordAction(
  _state: FormState,
  formData: FormData,
): Promise<FormState> {
  const { userId } = await verifySession();
  const parsed = ChangePasswordSchema.safeParse({
    currentPassword: formData.get("currentPassword"),
    newPassword: formData.get("newPassword"),
  });
  if (!parsed.success) {
    return { errors: z_flatten(parsed) };
  }

  try {
    await changePassword(userId, parsed.data.currentPassword, parsed.data.newPassword);
  } catch (error) {
    return { message: currentPasswordMessage(error) };
  }

  // パスワードを変えると、この端末も含めてすべての端末がログアウトされる
  await signOut({ redirect: false });
  redirect("/login?passwordChanged=1");
}

// 「すべての端末からログアウト」（この端末も含む）
export async function logoutAllDevicesAction() {
  const { userId } = await verifySession();
  await logoutAllDevices(userId);
  await signOut({ redirect: false });
  redirect("/login?loggedOutAll=1");
}

// 申し込み中のパスワード再設定（24時間後に有効になる予定のもの）を取り消す
export async function cancelPendingPasswordResetAction() {
  const { userId } = await verifySession();
  await cancelPendingPasswordReset(userId);
  revalidatePath("/account");
}

export async function requestEmailChangeAction(
  _state: FormState,
  formData: FormData,
): Promise<FormState> {
  const { userId } = await verifySession();
  const parsed = ChangeEmailSchema.safeParse({
    newEmail: formData.get("newEmail"),
    currentPassword: formData.get("currentPassword"),
  });
  if (!parsed.success) {
    return { errors: z_flatten(parsed) };
  }

  try {
    await requestEmailChange(userId, parsed.data.newEmail, parsed.data.currentPassword);
  } catch (error) {
    if (error instanceof Error && error.message === "email_already_in_use") {
      return { errors: { newEmail: ["このメールアドレスは既に使用されています。"] } };
    }
    if (error instanceof Error && error.message === "no_password_set") {
      return { message: "メールアドレスを変更するには、先にパスワードを設定してください。" };
    }
    return { message: currentPasswordMessage(error) };
  }

  return { message: "確認メールを送信しました。新しいアドレス宛のメール内のリンクをクリックすると変更が確定します。" };
}

export async function setInitialPasswordAction(
  _state: FormState,
  formData: FormData,
): Promise<FormState> {
  const { userId } = await verifySession();
  const parsed = SetInitialPasswordSchema.safeParse({
    newPassword: formData.get("newPassword"),
  });
  if (!parsed.success) {
    return { errors: z_flatten(parsed) };
  }

  try {
    await setInitialPassword(userId, parsed.data.newPassword);
  } catch {
    return { message: "パスワードを設定できませんでした。ページを再読み込みしてお試しください。" };
  }

  return { message: "パスワードを設定しました。" };
}

export async function removePasswordAction(
  _state: FormState,
  formData: FormData,
): Promise<FormState> {
  const { userId } = await verifySession();
  const parsed = RemovePasswordSchema.safeParse({
    currentPassword: formData.get("currentPassword"),
  });
  if (!parsed.success) {
    return { errors: z_flatten(parsed) };
  }

  try {
    await removePassword(userId, parsed.data.currentPassword);
  } catch (error) {
    return { message: currentPasswordMessage(error) };
  }

  return { message: "パスワードを削除しました。次回からはメールのログイン用リンクでログインできます。" };
}

export async function confirmEmailChangeAction(token: string) {
  try {
    await confirmEmailChange(token);
  } catch {
    redirect("/account?emailChange=error");
  }
  redirect("/account?emailChange=success");
}

// 本人が自分の氏名を直す。掛け持ちしている全部の会社の名簿に反映される
export async function updateMyNameAction(input: PersonNameInput) {
  const { userId } = await verifySession();
  const name = joinPersonName(input);
  if (!name) throw new Error("invalid_name");
  await prisma.user.update({ where: { id: userId }, data: { name } });
  revalidatePath("/", "layout");
}

// カレンダーの週の始まり（日曜／月曜）を本人が選ぶ。全ページのカレンダーに効くので、レイアウトごと読み直す
export async function setWeekStartAction(mondayFirst: boolean) {
  const { userId } = await verifySession();
  await prisma.user.update({ where: { id: userId }, data: { weekStartsMonday: mondayFirst === true } });
  revalidatePath("/", "layout");
}

// スタッフ本人が「シフト前のお知らせ（1時間前・当日の朝）」を受け取るかどうか。
// 止めても、時間の変更・シフトの取り消しなど大事なお知らせは今まで通り届く
export async function setShiftReminderAction(enabled: boolean) {
  const { userId } = await verifySession();
  await prisma.user.update({ where: { id: userId }, data: { shiftReminderOptOut: enabled !== true } });
  revalidatePath("/account");
}
