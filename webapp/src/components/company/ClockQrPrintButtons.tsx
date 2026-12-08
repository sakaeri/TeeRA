"use client";

// 打刻用QRの「印刷する」「画像で保存」。ホーム画面に追加したアプリ（iPhone）では印刷が効かないので、
// 画像で保存してから印刷・共有できるようにしておく。
export function ClockQrPrintButtons({ pngDataUrl, fileName }: { pngDataUrl: string; fileName: string }) {
  return (
    <div className="print-hide mt-4 grid grid-cols-2 gap-2">
      <button
        type="button"
        onClick={() => window.print()}
        className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
        data-testid="clock-qr-print"
      >
        🖨 印刷する
      </button>
      <a
        href={pngDataUrl}
        download={fileName}
        className="rounded-lg border border-border bg-white px-4 py-2 text-center text-sm font-semibold text-foreground"
      >
        画像で保存
      </a>
    </div>
  );
}
