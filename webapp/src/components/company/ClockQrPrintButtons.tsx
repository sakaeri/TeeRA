"use client";

import { useEffect, useMemo, useState } from "react";

// 打刻用QRの「印刷する」「画像で保存」。
// ホーム画面に追加したアプリ（とくにiPhone）では window.print() も <a download> も効かないので、
// 共有シート（navigator.share でPNGを渡す）を使う。共有シートには「画像を保存」「プリント」が出る。
// 共有シートが使えないブラウザ（PCなど）は、今まで通り印刷ダイアログ・ダウンロードにする。
function isStandaloneApp() {
  if (typeof window === "undefined") return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true || window.matchMedia?.("(display-mode: standalone)").matches === true;
}

function dataUrlToFile(dataUrl: string, fileName: string) {
  const [head, base64] = dataUrl.split(",");
  const mime = head.match(/data:([^;]+)/)?.[1] ?? "image/png";
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new File([bytes], fileName, { type: mime });
}

// 保存・印刷する画像は、画面と同じ「会社名・打刻用QR・QR・読み取り方」をまとめた1枚にする（A4縦の比率）
const POSTER_W = 1240;
const POSTER_H = 1754;
const FONT = '"Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", "Yu Gothic", Meiryo, sans-serif';
const SERIF = '"Hiragino Mincho ProN", "Noto Serif JP", "Yu Mincho", serif';

function fitFont(ctx: CanvasRenderingContext2D, text: string, family: string, weight: string, size: number, maxWidth: number) {
  let px = size;
  ctx.font = `${weight} ${px}px ${family}`;
  while (px > 28 && ctx.measureText(text).width > maxWidth) {
    px -= 4;
    ctx.font = `${weight} ${px}px ${family}`;
  }
}

function drawPoster(qr: HTMLImageElement, companyName: string, lines: string[], note: string) {
  const canvas = document.createElement("canvas");
  canvas.width = POSTER_W;
  canvas.height = POSTER_H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, POSTER_W, POSTER_H);
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  const cx = POSTER_W / 2;
  const maxW = POSTER_W - 160;

  ctx.fillStyle = "#0b3d2e";
  fitFont(ctx, companyName, SERIF, "bold", 84, maxW);
  ctx.fillText(companyName, cx, 250);

  ctx.fillStyle = "#1f2a24";
  ctx.font = `bold 64px ${FONT}`;
  ctx.fillText("打刻用QR", cx, 370);

  const size = 860;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(qr, cx - size / 2, 430, size, size);

  ctx.fillStyle = "#1f2a24";
  lines.forEach((line, i) => {
    fitFont(ctx, line, FONT, "normal", 52, maxW);
    ctx.fillText(line, cx, 1400 + i * 76);
  });
  ctx.fillStyle = "#8b968e";
  fitFont(ctx, note, FONT, "normal", 34, maxW);
  ctx.fillText(note, cx, 1400 + lines.length * 76 + 50);
  return canvas;
}

export function ClockQrPrintButtons({
  pngDataUrl,
  fileName,
  companyName,
  lines,
  note,
}: {
  pngDataUrl: string;
  fileName: string;
  companyName: string;
  // QRの下の読み取り方（1行ずつ）
  lines: string[];
  note: string;
}) {
  // 共有シートは押した瞬間に呼ばないと（iPhoneでは）開かないので、ファイルは先に作っておく。
  // 会社名などを入れた1枚ができるまでは、QRだけの画像を使う
  const qrOnly = useMemo(() => dataUrlToFile(pngDataUrl, fileName), [pngDataUrl, fileName]);
  const [poster, setPoster] = useState<File | null>(null);
  const file = poster ?? qrOnly;
  const [message, setMessage] = useState<string | null>(null);
  const linesKey = lines.join("\n");

  useEffect(() => {
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      const canvas = drawPoster(img, companyName, linesKey.split("\n"), note);
      canvas?.toBlob((blob) => {
        if (!cancelled && blob) setPoster(new File([blob], fileName, { type: "image/png" }));
      }, "image/png");
    };
    img.src = pngDataUrl;
    return () => {
      cancelled = true;
    };
  }, [pngDataUrl, fileName, companyName, linesKey, note]);

  function canShareFile() {
    return typeof navigator.canShare === "function" && navigator.canShare({ files: [file] });
  }

  async function shareFile(hint: string) {
    try {
      await navigator.share({ files: [file], title: "打刻用QR" });
      setMessage(null);
    } catch (e) {
      // 自分で閉じた時（AbortError）は何もしない
      if (!(e instanceof DOMException && e.name === "AbortError")) setMessage(hint);
    }
  }

  function download() {
    const url = URL.createObjectURL(file);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  async function onPrint() {
    // ホーム画面のアプリでは印刷ダイアログが出ないので、共有シートの「プリント」を使ってもらう
    if (isStandaloneApp() && canShareFile()) {
      await shareFile("うまく開けない時は、QRの画像を長押しして保存してから印刷してください。");
      return;
    }
    window.print();
  }

  async function onSave() {
    if (canShareFile()) {
      await shareFile("うまく開けない時は、QRの画像を長押しして保存してください。");
      return;
    }
    download();
  }

  return (
    <div className="print-hide mt-4">
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={onPrint}
          className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
          data-testid="clock-qr-print"
        >
          🖨 印刷する
        </button>
        <button
          type="button"
          onClick={onSave}
          className="rounded-lg border border-border bg-white px-4 py-2 text-center text-sm font-semibold text-foreground"
          data-testid="clock-qr-save"
        >
          画像で保存
        </button>
      </div>
      {message ? <p className="mt-2 text-xs text-muted" role="status">{message}</p> : null}
    </div>
  );
}
