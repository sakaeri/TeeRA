import { put } from "@vercel/blob";
import { requireActiveMembership } from "@/lib/auth/session";

// Shared upload endpoint for anything a company member needs to attach a
// file to — promo item images (company admin), staff ID documents (staff
// themselves or a company admin uploading on their behalf). Any active
// membership role may use it; files are stored under a per-company prefix
// so one company can never guess/access another's blob path.
// Vercelの関数が受け取れる本文は約4.5MBまで（画像はブラウザ側で縮小してから送る）
const MAX_BYTES = 4 * 1024 * 1024;

export async function POST(request: Request) {
  const { membership } = await requireActiveMembership();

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
  const blob = await put(`${membership.companyId}/${Date.now()}.${ext}`, file, {
    access: "public",
    addRandomSuffix: true,
  });

  return Response.json({ url: blob.url });
}
