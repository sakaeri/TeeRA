// PDFを共有した時に一緒に届く文字（「給料明細 2026年11月 星野裕子」のように、何の書類か・いつの分か・誰の分か）。
// ファイル名は英語のまま（日本語のファイル名だとLINEで送れないことがあるため）にして、
// この文字は X-Pdf-Title で渡し、PdfViewer が共有の title に使う

// "2026-11" → "2026年11月"
export function pdfMonthLabel(ym: string) {
  const m = /^(\d{4})-(\d{1,2})$/.exec(ym);
  return m ? `${m[1]}年${Number(m[2])}月` : ym;
}

// ["給料明細", "2026年11月", "星野　裕子"] → "給料明細 2026年11月 星野裕子"
export function pdfTitle(parts: (string | null | undefined)[]) {
  return parts
    .map((p) => (p ?? "").replace(/[\s\u3000]+/g, "").slice(0, 60))
    .filter(Boolean)
    .join(" ");
}

// Content-Disposition（英語のファイル名）と、共有の時に一緒に届く文字
export function pdfDispositionHeaders(title: string, fileName: string, type: "inline" | "attachment" = "inline") {
  return {
    "Content-Disposition": `${type}; filename="${fileName}"`,
    "X-Pdf-Title": encodeURIComponent(title),
  };
}
