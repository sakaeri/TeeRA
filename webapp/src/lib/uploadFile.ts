"use client";

// サーバー（Vercel）が1回に受け取れるのは約4.5MBまで。スマホの写真はそれを
// 超えることが多いので、画像は送る前にブラウザで縮小してから送る。
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_EDGE = 2400;
const SHRINK_OVER_BYTES = 1.5 * 1024 * 1024;

async function shrinkImage(file: File): Promise<File> {
  if (!file.type.startsWith("image/") || file.type === "image/gif" || file.type === "image/svg+xml") return file;
  try {
    // createImageBitmapは写真の向き（EXIF）をそのまま反映する
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size <= SHRINK_OVER_BYTES) {
      bitmap.close();
      return file;
    }
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.[^.]*$/, "") + ".jpg", { type: "image/jpeg" });
  } catch {
    // ブラウザが読めない形式（パソコンのHEICなど）はそのまま送る
    return file;
  }
}

// 既定では、見てよい人だけが開ける形で保存する。スタッフ全員に見せる販促品の画像だけ visibility: "public"
export async function uploadFile(original: File, visibility: "private" | "public" = "private"): Promise<string> {
  const file = await shrinkImage(original);
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error("ファイルが大きすぎます（4MBまで）。写真を撮り直すか、小さくしてから選んでください。");
  }
  const form = new FormData();
  form.append("file", file);
  form.append("visibility", visibility);
  const res = await fetch("/api/upload", { method: "POST", body: form });
  if (!res.ok) {
    if (res.status === 413) throw new Error("ファイルが大きすぎます（4MBまで）。写真を撮り直すか、小さくしてから選んでください。");
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error ?? "アップロードに失敗しました。もう一度お試しください。");
  }
  const body = await res.json().catch(() => null);
  if (!body?.url) throw new Error("アップロードに失敗しました。ページを開き直してお試しください。");
  return body.url as string;
}
