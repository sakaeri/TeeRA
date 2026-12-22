// PDFのファイル名（共有した時・保存した時に見える名前）。「給料明細_2026年11月_星野裕子.pdf」のように、
// 何の書類か・いつの分か・誰の分かが分かる日本語の名前にする。
// 日本語の名前は filename* で渡し、古いブラウザ向けに英語の名前も filename に付ける

// "2026-11" → "2026年11月"
export function pdfMonthLabel(ym: string) {
  const m = /^(\d{4})-(\d{1,2})$/.exec(ym);
  return m ? `${m[1]}年${Number(m[2])}月` : ym;
}

// ファイル名に使えない文字と空白を取る
function clean(part: string) {
  return part.replace(/[\\/:*?"<>|\s\u3000]+/g, "").slice(0, 60);
}

// ["給料明細", "2026年11月", "星野裕子"] → "給料明細_2026年11月_星野裕子.pdf"
export function pdfFileName(parts: (string | null | undefined)[]) {
  return `${parts.map((p) => clean(p ?? "")).filter(Boolean).join("_")}.pdf`;
}

export function pdfContentDisposition(name: string, asciiFallback: string, type: "inline" | "attachment" = "inline") {
  return `${type}; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
