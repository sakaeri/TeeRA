import { verifySession, getActiveMembership } from "@/lib/auth/session";
import { NOTE_ATTACHMENT_CONTENT_TYPES } from "@/lib/noteAttachments";
import { registerNoteFile } from "@/lib/domain/privateFiles";

// ブラウザが暗号化してVercel Blobへ送ったファイルを、鍵と一緒に登録する。
// 返すURL（/api/files/...）を、メモを保存するときに添付として渡す。
export async function POST(request: Request) {
  const { userId } = await verifySession();
  const membership = await getActiveMembership(userId);
  if (!membership) return Response.json({ error: "forbidden" }, { status: 403 });

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const { blobUrl, key, contentType } = body ?? {};
  if (
    typeof blobUrl !== "string" ||
    typeof key !== "string" ||
    typeof contentType !== "string" ||
    !(NOTE_ATTACHMENT_CONTENT_TYPES as readonly string[]).includes(contentType)
  ) {
    return Response.json({ error: "invalid_file" }, { status: 400 });
  }
  try {
    const url = await registerNoteFile({ companyId: membership.companyId, userId, blobUrl, key, contentType });
    return Response.json({ url });
  } catch {
    return Response.json({ error: "invalid_file" }, { status: 400 });
  }
}
