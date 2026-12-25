import "server-only";
import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { lookupInvite } from "@/lib/domain/invites";

// 会社を作れるのは、申込コード入りのURLから来た人だけ（スタッフが間違えて会社を作らないように）。
// コードは2種類：
// ・営業代行などに渡すURL（forUserId なし）— 何社でも使える。label でどこ経由かを見分ける
// ・トップページから会社名・電話番号を入れて申し込んだ人のもの（forUserId あり）— 本人だけが使える
const SELF_APPLICATION_LABEL = "トップページからの申し込み";

function newCode() {
  return randomBytes(9).toString("base64url");
}

// 登録画面のURLに付いたコード。誰でも使えるもの（営業代行などに渡したURL）だけ
export async function findSharedSignupCode(code: string | undefined) {
  if (!code) return null;
  return prisma.signupCode.findFirst({ where: { code, forUserId: null, disabledAt: null } });
}

// 本人の申し込み。やり直したら、前の申し込みは消す
export async function createCompanyApplication(
  userId: string,
  { companyName, phoneNumber, jobTitle }: { companyName: string; phoneNumber: string; jobTitle: string },
) {
  const [, created] = await prisma.$transaction([
    prisma.signupCode.deleteMany({ where: { forUserId: userId, companies: { none: {} } } }),
    prisma.signupCode.create({
      data: { code: newCode(), label: SELF_APPLICATION_LABEL, forUserId: userId, companyName, phoneNumber, jobTitle },
    }),
  ]);
  return created;
}

export async function setUserSignupCode(userId: string, signupCodeId: string | null) {
  await prisma.user.update({ where: { id: userId }, data: { signupCodeId } });
}

export type CompanySignupGrant = { signupCodeId: string | null; companyName: string | null; phoneNumber: string | null };

// この人が会社を作ってよいか。だめなら null
export async function findCompanySignupGrant(
  userId: string,
  params: { code?: string; inviteToken?: string },
): Promise<CompanySignupGrant | null> {
  const byUrl = params.code
    ? await prisma.signupCode.findFirst({
        where: { code: params.code, disabledAt: null, OR: [{ forUserId: null }, { forUserId: userId }] },
      })
    : null;
  // 登録した時のコード。登録の後でURLを止めても、登録済みの人は最後まで進める
  const code = byUrl ?? (await prisma.user.findUnique({ where: { id: userId }, select: { signupCode: true } }))?.signupCode;
  if (code) return { signupCodeId: code.id, companyName: code.companyName, phoneNumber: code.phoneNumber };

  // 取引先からの招待は会社同士を結びつけるものなので、会社を作れる
  if (params.inviteToken) {
    const lookup = await lookupInvite(params.inviteToken);
    if (lookup.status === "valid" && (lookup.invite.kind === "CLIENT_UPGRADE" || lookup.invite.kind === "AGENCY_UPGRADE")) {
      return { signupCodeId: null, companyName: null, phoneNumber: null };
    }
  }
  return null;
}

// 間違えて作った会社を消した人が、また会社を作る画面に戻らないようにする
export async function revokeCompanySignup(userId: string) {
  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { signupCodeId: null } }),
    prisma.signupCode.deleteMany({ where: { forUserId: userId } }),
  ]);
}

// ---- 運営者が営業代行などに渡すURL（GitHub Actionsの signup-links.yml から動かす） ----

export async function createSharedSignupCode(label: string) {
  return prisma.signupCode.create({ data: { code: newCode(), label } });
}

export async function disableSharedSignupCode(code: string) {
  const result = await prisma.signupCode.updateMany({
    where: { code, forUserId: null, disabledAt: null },
    data: { disabledAt: new Date() },
  });
  return result.count > 0;
}

export async function listSignupSummary() {
  const [shared, selfApplied, selfCompanies] = await Promise.all([
    prisma.signupCode.findMany({
      where: { forUserId: null },
      orderBy: { createdAt: "asc" },
      include: { _count: { select: { companies: true } } },
    }),
    prisma.signupCode.count({ where: { forUserId: { not: null } } }),
    prisma.company.count({ where: { signupCode: { forUserId: { not: null } } } }),
  ]);
  return {
    links: shared.map((s) => ({ label: s.label, code: s.code, disabled: s.disabledAt !== null, companies: s._count.companies })),
    topPage: { applications: selfApplied, companies: selfCompanies },
  };
}
