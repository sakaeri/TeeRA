"use client";

// PDF（同じサイトのURL）を画像（PNG）にする。ページを縦につなげて1枚にし、
// ページが多い時はスマホのブラウザで描ける大きさを超えないよう、数ページずつ別の画像に分ける。
const SCALE = 1.5;
const PAGES_PER_IMAGE = 6;

export async function pdfUrlToPngFiles(url: string, baseName: string): Promise<File[]> {
  const res = await fetch(url, { credentials: "same-origin" });
  if (!res.ok || !(res.headers.get("content-type") ?? "").includes("pdf")) throw new Error("not_pdf");
  const buffer = await res.arrayBuffer();
  // 古めのiPhone・Androidのブラウザでも動くよう、互換版（legacy）を使う（PDFの表示画面と同じ）
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url).toString();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buffer) }).promise;

  const pages: HTMLCanvasElement[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const viewport = page.getViewport({ scale: SCALE });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvas, viewport }).promise;
    pages.push(canvas);
  }

  const files: File[] = [];
  const chunks = Math.ceil(pages.length / PAGES_PER_IMAGE);
  for (let c = 0; c < chunks; c++) {
    const part = pages.slice(c * PAGES_PER_IMAGE, (c + 1) * PAGES_PER_IMAGE);
    const out = document.createElement("canvas");
    out.width = Math.max(...part.map((p) => p.width));
    out.height = part.reduce((h, p) => h + p.height, 0);
    const ctx = out.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, out.width, out.height);
    let y = 0;
    for (const p of part) {
      ctx.drawImage(p, 0, y);
      y += p.height;
    }
    const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("image_failed");
    const suffix = chunks > 1 ? `-${c + 1}` : "";
    files.push(new File([blob], `${baseName}${suffix}.png`, { type: "image/png" }));
  }
  return files;
}

// スマホは共有メニュー（LINE・保存など）、使えなければダウンロード
export async function shareOrDownloadFiles(files: File[]) {
  if (files.length === 0) return;
  if (navigator.canShare?.({ files })) {
    try {
      await navigator.share({ files });
      return;
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
    }
  }
  for (const file of files) {
    const url = URL.createObjectURL(file);
    const a = document.createElement("a");
    a.href = url;
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
