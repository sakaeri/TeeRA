import * as z from "zod";

export const RegisterSchema = z.object({
  // 姓と名をつないだもの（lib/personName.ts）。片方でも欠けていればnullで届く
  name: z.string({ error: "姓と名の両方を入力してください。" }),
  email: z.email({ error: "有効なメールアドレスを入力してください。" }).trim(),
});

// 役職の欄にこう書く人は、スタッフが間違えて会社として申し込もうとしている
const NOT_JOB_TITLES = ["スタッフ", "一般スタッフ", "アルバイト", "バイト", "パート", "派遣", "派遣スタッフ", "なし", "無し", "ない", "無"];

// 会社としての申し込み（トップページから）
export const CompanyApplicationSchema = z.object({
  companyName: z.string({ error: "会社名を入力してください。" }).trim().min(1, { error: "会社名を入力してください。" }).max(100, { error: "100文字以内で入力してください。" }),
  // 全角の数字やいろいろな横棒も受け付けて、半角にそろえる
  phoneNumber: z
    .string({ error: "電話番号を入力してください。" })
    .transform((v) => v.normalize("NFKC").replace(/[‐‑–—―−ーｰ]/g, "-").replace(/\s/g, ""))
    .refine((v) => /^[0-9()-]+$/.test(v) && /^0\d{9,10}$/.test(v.replace(/\D/g, "")), {
      error: "電話番号を正しく入力してください（例：03-1234-5678）。",
    }),
  jobTitle: z
    .string({ error: "役職を入力してください。" })
    .trim()
    .min(1, { error: "役職を入力してください。" })
    .max(50, { error: "50文字以内で入力してください。" })
    .refine((v) => !NOT_JOB_TITLES.includes(v), { error: "スタッフの方は、会社から届く招待URLから登録できます。" }),
});

export const CreateCompanySchema = z.object({
  name: z.string().trim().min(1, { error: "本部名を入力してください。" }),
});

export const ProfileUpdateSchema = z.object({
  name: z.string().trim().min(1, { error: "氏名を入力してください。" }),
  email: z.email({ error: "有効なメールアドレスを入力してください。" }).trim(),
  password: z
    .string()
    .min(8, { error: "8文字以上で入力してください。" })
    .optional()
    .or(z.literal("")),
});

const NEW_PASSWORD_SCHEMA = z
  .string()
  .min(8, { error: "8文字以上で入力してください。" })
  .regex(/[a-zA-Z]/, { error: "英字を1文字以上含めてください。" })
  .regex(/[0-9]/, { error: "数字を1文字以上含めてください。" });

export const ForgotPasswordSchema = z.object({
  email: z.email({ error: "有効なメールアドレスを入力してください。" }).trim(),
});

export const ResetPasswordSchema = z.object({
  password: NEW_PASSWORD_SCHEMA,
});

export const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1, { error: "現在のパスワードを入力してください。" }),
  newPassword: NEW_PASSWORD_SCHEMA,
});

export const ChangeEmailSchema = z.object({
  newEmail: z.email({ error: "有効なメールアドレスを入力してください。" }).trim(),
  currentPassword: z.string().min(1, { error: "現在のパスワードを入力してください。" }),
});

export const RequestMagicLinkSchema = z.object({
  email: z.email({ error: "有効なメールアドレスを入力してください。" }).trim(),
});

export const SetInitialPasswordSchema = z.object({
  newPassword: NEW_PASSWORD_SCHEMA,
});

export const RemovePasswordSchema = z.object({
  currentPassword: z.string().min(1, { error: "現在のパスワードを入力してください。" }),
});
