"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { upload } from "@vercel/blob/client";
import { PdfLink } from "@/components/PdfLink";
import {
  MAX_NOTE_ATTACHMENTS,
  MAX_NOTE_ATTACHMENT_BYTES,
  NOTE_ATTACHMENT_CONTENT_TYPES,
  NOTE_ATTACHMENT_PATH_PREFIX,
  type NoteAttachmentInput,
  type NoteAttachmentView,
} from "@/lib/noteAttachments";

// 保管庫は公開設定なので、ブラウザで暗号化してから送り、鍵はサーバーに預ける。
// 並びは lib/domain/privateFiles.ts と同じ：初期化ベクトル(12) + 認証タグ(16) + 暗号文
async function uploadEncrypted(file: File): Promise<string> {
  const rawKey = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["encrypt"]);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, await file.arrayBuffer()));
  const body = new Blob([iv, sealed.slice(-16), sealed.slice(0, -16)], { type: "application/octet-stream" });

  const blob = await upload(`${NOTE_ATTACHMENT_PATH_PREFIX}${Date.now()}.bin`, body, {
    access: "public",
    handleUploadUrl: "/api/note-attachments/upload",
    contentType: "application/octet-stream",
  });
  const res = await fetch("/api/note-attachments/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ blobUrl: blob.url, key: btoa(String.fromCharCode(...rawKey)), contentType: file.type }),
  });
  if (!res.ok) throw new Error("register_failed");
  return ((await res.json()) as { url: string }).url;
}

// メモ作成画面の「画像・PDFを添付」。選んだファイルはその場でアップロードし、
// 終わったものをvalueに入れる（メモの保存はアップロードが終わってから）。
export function NoteAttachmentPicker({
  value,
  onChange,
  onUploadingChange,
}: {
  value: NoteAttachmentInput[];
  onChange: (next: NoteAttachmentInput[]) => void;
  onUploadingChange?: (uploading: boolean) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [error, setError] = useState<string | null>(null);

  async function handleFiles(files: File[]) {
    setError(null);
    const room = MAX_NOTE_ATTACHMENTS - value.length;
    if (files.length > room) {
      setError(`添付できるのは${MAX_NOTE_ATTACHMENTS}件までです。`);
      files = files.slice(0, Math.max(room, 0));
    }
    const accepted = files.filter((f) => {
      if (!(NOTE_ATTACHMENT_CONTENT_TYPES as readonly string[]).includes(f.type)) {
        setError("画像（JPEG・PNGなど）かPDFを選んでください。");
        return false;
      }
      if (f.size > MAX_NOTE_ATTACHMENT_BYTES) {
        setError("1つのファイルは10MBまでです。");
        return false;
      }
      return true;
    });
    if (accepted.length === 0) return;

    setUploadingCount((n) => n + accepted.length);
    onUploadingChange?.(true);
    const uploaded: NoteAttachmentInput[] = [];
    for (const file of accepted) {
      try {
        const url = await uploadEncrypted(file);
        uploaded.push({ url, fileName: file.name, contentType: file.type, size: file.size });
      } catch {
        setError("アップロードできませんでした。もう一度お試しください。");
      }
    }
    onChange([...value, ...uploaded]);
    setUploadingCount((n) => n - accepted.length);
    onUploadingChange?.(false);
  }

  return (
    <div className="mt-2">
      {value.length > 0 ? (
        <ul className="mb-2 flex flex-col gap-1">
          {value.map((a, i) => (
            <li key={a.url} className="flex items-center justify-between gap-2 rounded-lg bg-background px-2 py-1 text-xs">
              <span className="truncate">
                {a.contentType === "application/pdf" ? "📄" : "🖼️"} {a.fileName}
              </span>
              <button
                type="button"
                aria-label={`${a.fileName}を外す`}
                onClick={() => onChange(value.filter((_, j) => j !== i))}
                className="shrink-0 text-muted hover:text-red-600"
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <input
        ref={inputRef}
        type="file"
        multiple
        accept="image/*,application/pdf"
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (files.length) handleFiles(files);
        }}
      />
      <button
        type="button"
        disabled={value.length >= MAX_NOTE_ATTACHMENTS || uploadingCount > 0}
        onClick={() => inputRef.current?.click()}
        className="text-xs font-semibold text-primary disabled:opacity-50"
      >
        {uploadingCount > 0 ? "アップロード中…" : `📎 画像・PDFを添付（${MAX_NOTE_ATTACHMENTS}件・1件10MBまで）`}
      </button>
      {error ? <p className="mt-1 text-xs text-red-600">{error}</p> : null}
    </div>
  );
}

// メモに付いている画像・PDF。画像は小さく並べ、タップで大きく表示（同じメモの画像は横にスライドして見られる）。
// PDFはアプリ内の表示画面で開く。
export function NoteAttachmentList({ attachments }: { attachments: NoteAttachmentView[] }) {
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  if (attachments.length === 0) return null;
  const images = attachments.filter((a) => !a.isPdf);
  const pdfs = attachments.filter((a) => a.isPdf);

  return (
    <div className="mt-2 flex flex-col gap-1.5">
      {images.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {images.map((a, i) => (
            <button
              key={a.id}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setOpenIndex(i);
              }}
              aria-label={`${a.fileName}を大きく表示`}
              className="h-16 w-16 overflow-hidden rounded-lg border border-border bg-background"
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- 権限を確かめて返すAPIの画像なのでnext/imageの最適化は使わない */}
              <img src={a.href} alt={a.fileName} className="h-full w-full object-cover" loading="lazy" />
            </button>
          ))}
        </div>
      ) : null}
      {pdfs.map((a) => (
        <PdfLink key={a.id} href={a.href} className="flex items-center gap-1 text-xs text-primary underline">
          <span aria-hidden>📄</span>
          <span className="truncate">{a.fileName}</span>
        </PdfLink>
      ))}

      {openIndex !== null ? <ImageViewer images={images} startIndex={openIndex} onClose={() => setOpenIndex(null)} /> : null}
    </div>
  );
}

// 画像を大きく表示する。横にスワイプ（PCは‹ ›・矢印キー）で同じメモの次の画像へ。背景か✕で閉じる
function ImageViewer({ images, startIndex, onClose }: { images: NoteAttachmentView[]; startIndex: number; onClose: () => void }) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(startIndex);
  const many = images.length > 1;

  // 開いた時は、押した画像の位置から見せる
  useEffect(() => {
    const el = trackRef.current;
    if (el) el.scrollLeft = startIndex * el.clientWidth;
  }, [startIndex]);

  const go = useCallback(
    (next: number) => {
      const el = trackRef.current;
      if (!el) return;
      const i = Math.max(0, Math.min(images.length - 1, next));
      el.scrollTo({ left: i * el.clientWidth, behavior: "smooth" });
    },
    [images.length],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight") go(index + 1);
      else if (e.key === "ArrowLeft") go(index - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, index, onClose]);

  const current = images[index] ?? images[0];
  const close = (e: React.MouseEvent) => {
    e.stopPropagation();
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col justify-center bg-black/80 py-4" onClick={close} data-testid="note-image-viewer">
      <button
        type="button"
        aria-label="閉じる"
        onClick={close}
        className="absolute right-4 top-[calc(1rem+env(safe-area-inset-top)*1.5)] z-10 flex h-10 w-10 items-center justify-center rounded-full bg-white/90 text-lg text-primary"
      >
        ✕
      </button>
      {/* 1枚ずつ止まる横スクロール（スマホは指で横にスライド） */}
      <div
        ref={trackRef}
        className="flex w-full snap-x snap-mandatory overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        onScroll={(e) => {
          const el = e.currentTarget;
          const i = Math.round(el.scrollLeft / Math.max(el.clientWidth, 1));
          if (i !== index) setIndex(i);
        }}
      >
        {images.map((a) => (
          <div key={a.id} className="flex w-full shrink-0 snap-center items-center justify-center px-4">
            {/* eslint-disable-next-line @next/next/no-img-element -- 権限を確かめて返すAPIの画像なのでnext/imageの最適化は使わない */}
            <img src={a.href} alt={a.fileName} className="max-h-[80vh] max-w-full rounded-lg object-contain" onClick={(e) => e.stopPropagation()} />
          </div>
        ))}
      </div>
      {many ? (
        <>
          <button
            type="button"
            aria-label="前の画像"
            disabled={index === 0}
            onClick={(e) => {
              e.stopPropagation();
              go(index - 1);
            }}
            className="absolute left-2 top-1/2 hidden h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/80 text-xl text-primary disabled:opacity-30 sm:flex"
          >
            ‹
          </button>
          <button
            type="button"
            aria-label="次の画像"
            disabled={index === images.length - 1}
            onClick={(e) => {
              e.stopPropagation();
              go(index + 1);
            }}
            className="absolute right-2 top-1/2 hidden h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/80 text-xl text-primary disabled:opacity-30 sm:flex"
          >
            ›
          </button>
        </>
      ) : null}
      <div className="mt-2 flex flex-col items-center gap-1.5 px-4">
        {many ? (
          <div className="flex gap-1.5" aria-hidden>
            {images.map((a, i) => (
              <span key={a.id} className={`h-1.5 w-1.5 rounded-full ${i === index ? "bg-white" : "bg-white/40"}`} />
            ))}
          </div>
        ) : null}
        <p className="max-w-full truncate text-xs text-white/80" data-testid="note-image-viewer-caption">
          {many ? `${index + 1} / ${images.length}　` : ""}
          {current.fileName}
        </p>
      </div>
    </div>
  );
}
