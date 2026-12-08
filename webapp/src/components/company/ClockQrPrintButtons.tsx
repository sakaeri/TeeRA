"use client";

import { useMemo, useState } from "react";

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

export function ClockQrPrintButtons({ pngDataUrl, fileName }: { pngDataUrl: string; fileName: string }) {
  // 共有シートは押した瞬間に呼ばないと（iPhoneでは）開かないので、ファイルは先に作っておく
  const file = useMemo(() => dataUrlToFile(pngDataUrl, fileName), [pngDataUrl, fileName]);
  const [message, setMessage] = useState<string | null>(null);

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
