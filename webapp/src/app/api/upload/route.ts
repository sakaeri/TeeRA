import { put } from "@vercel/blob";
import { requireActiveMembership } from "@/lib/auth/session";
import { storePrivateFile } from "@/lib/domain/privateFiles";

// 会社のメンバーが使う共通のアップロード口。身分証・契約書の書面・やることの画像は、
// 暗号化して保存し、見てよい人だけが開ける /api/files/... のURLを返す。
// 販促品の画像（visibility=public）だけは、公開のURLのまま置く。
// Vercelの関数が受け取れる本文は約4.5MBまで（画像はブラウザ側で縮小してから送る）
const MAX_BYTES = 4 * 1024 * 1024;

export async function POST(request: Request) {
  const { userId, membership } = await requireActiveMembership();

  const form = await request.formData();
  const file = form.get("file");
  if (!(file instanceof File)) {
    return Response.json({ error: "ファイルを選んでください。" }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return Response.json({ error: "ファイルが大きすぎます（4MBまで）。" }, { status: 400 });
  }

  // 日本語などのファイル名はそのまま使わず、拡張子だけ残す（プレビュー判定に使う）
  const ext = (file.name.match(/\.([A-Za-z0-9]{1,5})$/)?.[1] ?? "bin").toLowerCase();

  if (form.get("visibility") === "public") {
    const blob = await put(`${membership.companyId}/${Date.now()}.${ext}`, file, {
      access: "public",
      addRandomSuffix: true,
    });
    return Response.json({ url: blob.url });
  }

  const url = await storePrivateFile({
    companyId: membership.companyId,
    uploadedByUserId: userId,
    data: Buffer.from(await file.arrayBuffer()),
    contentType: file.type,
    ext,
  });
  return Response.json({ url });
}
