import { verifySession, getActiveMembership } from "@/lib/auth/session";
import { canManageAny, hasAnyTeamManagementRole, isCompanyScopeAdmin } from "@/lib/auth/permissions";
import { privateFileId, readPrivateFile } from "@/lib/domain/privateFiles";
import { getStaffTeamIds } from "@/lib/domain/teams";
import { prisma } from "@/lib/prisma";

// 身分証・契約書の書面・やることの画像を、見てよい人にだけ返す：
// ・書類の本人
// ・その会社で本人のスタッフ詳細を見られる人（本部の管理者・編集者、本人のチームのマネージャー）
// ・やることの画像 — その会社の管理画面に入れる人
// ・まだ書類として保存していないもの — アップロードした本人（選んだ直後の確認用）
export async function GET(_request: Request, { params }: RouteContext<"/api/files/[id]">) {
  const { id } = await params;
  const { userId } = await verifySession();
  const file = await prisma.privateFile.findUnique({ where: { id: privateFileId(id) } });
  if (!file) return new Response("not found", { status: 404 });

  let allowed = false;
  if (!file.attachedAt) {
    allowed = file.uploadedByUserId === userId;
  } else if (file.purpose !== "DOCUMENT") {
    // メモの添付は、メモごとの権限を確かめる /api/note-attachments/[id] からだけ見られる
    allowed = false;
  } else if (file.subjectUserId === userId) {
    allowed = true;
  } else {
    const membership = await getActiveMembership(userId);
    if (membership && membership.companyId === file.companyId) {
      allowed = file.subjectUserId
        ? canManageAny(membership, await getStaffTeamIds(file.subjectUserId))
        : isCompanyScopeAdmin(membership) || hasAnyTeamManagementRole(membership);
    }
  }
  if (!allowed) return new Response("forbidden", { status: 403 });

  const data = await readPrivateFile(file);
  if (!data) return new Response("not found", { status: 404 });
  // 画像・PDF以外（HTMLなど）をこのサイトの中で開くと危ないので、ダウンロードにする
  const inline = file.contentType !== "application/octet-stream";
  return new Response(new Blob([new Uint8Array(data)]).stream(), {
    headers: {
      "Content-Type": file.contentType,
      "Content-Disposition": inline ? "inline" : "attachment",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
