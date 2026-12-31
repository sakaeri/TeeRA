"use client";

import { useRouter } from "next/navigation";
import { pdfViewerHref } from "@/lib/pdfViewerHref";

// スタッフ向けの使い方マニュアル。会社向け（設定の「使い方」）と同じく、印刷すると1ページ3項目に収まる。
// ホーム画面に追加したアプリ（iPhone）では印刷が効かないので、スマホでは同じ内容のPDF
// （public/howto/staff-manual.pdf）をアプリ内で開く。
// ※ 内容を直したら scripts/generate-manual-pdf.mjs でPDFも作り直すこと。
const SECTIONS: { id: string; title: string; image: string; steps: string[]; note?: string; pageBreak?: boolean }[] = [
  {
    id: "staff-howto-login",
    title: "①アプリをホーム画面に追加してログインする",
    image: "/howto/staff-login.png",
    steps: [
      "会社から届いた招待URLを開いて、名前とメールアドレスを登録する",
      "iPhoneはSafariの共有ボタン（□に↑）→「ホーム画面に追加」、AndroidはChromeの「︙」→「ホーム画面に追加」で、アプリのように使える",
      "ログインは、メールアドレスを入れると届くメールの6桁のコードをアプリに入力する（メールのリンクを開いてもログインできます）",
    ],
    note: "右上の丸いアイコン→鉛筆マークの「アカウント設定」で、プッシュ通知をオンにしておくと、シフトやお知らせにすぐ気づけます（どんな時に届くかは⑪）。カレンダーの週の始まり（日曜／月曜）もここで選べます。",
  },
  {
    id: "staff-howto-contract",
    title: "②契約書を確認して同意する",
    image: "/howto/staff-contract.png",
    steps: [
      "ログインした後、会社から契約書が届いていると、アプリを開いたときに確認の画面が出る（同意するまで他の画面は使えません）",
      "「契約書の内容 → 身分証明書 → 振込先 → 署名」の順に進めて、最後に「同意する」",
      "同意すると、控えのPDFがメールで届く。あとからメニューの「設定」でも見られる",
    ],
    note: "身分証・振込先は一度出せば、次の契約書では最初から入っています（直すこともできます）。",
  },
  {
    id: "staff-howto-calendar",
    title: "③カレンダーで自分のシフトを見る",
    image: "/howto/staff-calendar.png",
    steps: [
      "メニューの「カレンダー」に、自分のシフトが勤務先の名前つきで出る",
      "日付をタップすると、その日の時間・業務内容・勤務地などが見られる",
      "出勤時間が「未定」のシフトは、時間が決まると通知が届き、カレンダーにも反映される",
    ],
    note: "「調整中」と出ているシフトは、勤務先の都合で調整しています。会社からの連絡を待ってください。",
  },
  {
    id: "staff-howto-request",
    title: "④シフト希望を出す",
    image: "/howto/staff-shift-request.png",
    steps: [
      "カレンダー右下の「＋」→「出勤・休みの希望を出す」（または日付をタップして「＋シフト希望を作成」）",
      "日付を選び、「出勤希望」か「休み希望」かを選んで送る（何日分かまとめて出せます）。申請済みの日は薄い青で表示されます（会社の設定で、どちらか一方だけの場合もあります）",
      "カレンダーでは、申請中は薄い青（出勤申請中・休み申請中）、シフト確定は緑、会社が休みに確定した日はグレーの「休み」。日付をタップすると申請を取り消せます",
      "会社がシフトを作ると、カレンダーにシフトとして出る",
    ],
    pageBreak: true,
  },
  {
    id: "staff-howto-recruit",
    title: "⑤募集に応募する",
    image: "/howto/staff-recruitments.png",
    steps: [
      "メニューの「募集」を開くと、カレンダーの日付に募集の件数が出る（シフトが入っている日は薄い緑）",
      "日付をタップすると、その日の募集が開く。▼で業務内容・時間・備考などを確かめ、「応募する」",
      "応募すると、そのままシフトとして確定し、カレンダーに出る",
    ],
    note: "自分のシフトと時間が重なる募集や、満員の募集は出ません。",
  },
  {
    id: "staff-howto-timecard",
    title: "⑥業務報告（勤務開始・勤務終了）",
    image: "/howto/staff-timecard-mobile.png",
    steps: [
      "勤務の日は「業務報告」（またはカレンダー右下の「＋」→「業務報告をする」）を開き、着いたら「勤務開始」。報告がたまったら「まとめて報告」で一度に出せます（全部の日を同じ時間にしたり、欠勤・キャンセルを▼で選んだりできます）",
      "休憩時間や業務内容は、勤務中いつでも入力できる（業務内容は、その勤務先のものから選ぶ。無ければ新しく入力する）",
      "終わったら「勤務終了」。退勤と同時に業務報告が会社に届く",
      "押し忘れた時は、あとでその日のカードに実際の時刻を入れて提出する。提出後も、承認される前なら「修正する」で直せる",
    ],
    note: "当日に別の現場へ回った時は、報告の「勤務先」を変えて提出すると、その勤務先に振り替わります。会社が時刻を直したときは「要確認」になります。内容を確かめて確認してください。",
  },
  {
    id: "staff-howto-unscheduled",
    title: "⑦シフトが無い日に働いた時（シフト外の勤務）",
    image: "/howto/staff-unscheduled.png",
    steps: [
      "急に呼ばれて働いた日など、シフトが無い日は、業務報告のページの「＋シフト外の業務報告を出す」（カレンダーの「＋」からも出せます）",
      "勤務先・日付・業務内容・出勤と退勤の時刻・休憩を入れて提出する（業務内容は、選んだ勤務先のものが候補に出て、押すと入る）",
      "会社が承認すると、ほかの勤務と同じように給料に反映される",
    ],
    pageBreak: true,
  },
  {
    id: "staff-howto-notices",
    title: "⑧お知らせを見る",
    image: "/howto/staff-notices.png",
    steps: [
      "会社からのお知らせは、メニューの「お知らせ」とホームに出る（まだ読んでいないものは太字）",
      "タップすると本文や添付の画像・PDFが開き、既読になる",
    ],
  },
  {
    id: "staff-howto-payslips",
    title: "⑨給料明細を見る",
    image: "/howto/staff-payslips.png",
    steps: [
      "右上の丸いアイコン→「給料明細」（または「設定」の「給料明細」）を開く",
      "最初だけ「電子で受け取ることに同意する」を押すと、会社が発行した明細が月ごとに見られる",
      "タップするとPDFが開き、「保存・共有」から保存や印刷ができる。明細が届いたり修正されたりするとお知らせが届く",
    ],
    note: "同意しない場合は、これまで通り会社から受け取ってください。業務委託の方は「支払明細」として届きます。",
  },
  {
    id: "staff-howto-invoice",
    title: "⑩請求書を出す（業務委託の方）",
    image: "/howto/staff-invoice.png",
    steps: [
      "会社が請求書を作って確認を依頼すると、お知らせが届く。右上の丸いアイコン→「請求書」を開き、「確認してください」から開く（業務委託の契約がある方だけに出ます）",
      "勤務（承認済みの業務報告から会社の単価で入っています）・その他の項目・金額を確かめる。週払いなどで月の途中までの分に分かれている時は、上に対象期間が出る",
      "名前・住所・インボイスの登録番号（持っている方だけ）・振込先を確かめて「この内容で発行する」。違うところがあれば「直してほしい」で会社に知らせる（会社が直して、もう一度届きます）。発行した請求書は「発行済み」でPDFも見られる",
    ],
    note: "金額は会社が決めた単価で計算されています。一度請求した勤務は、ほかの請求書には入りません。源泉徴収・消費税の扱いは会社が決めます。",
    pageBreak: true,
  },
];

// ⑪ 通知が届くタイミング（emailNotifications.ts などで実際に送っているものと合わせること）
const NOTIFICATIONS: { when: string; what: string; how: string }[] = [
  { when: "シフト開始の約1時間前", what: "まもなくシフト開始です（押すと打刻画面が開く）", how: "プッシュ・メール（アカウント設定でオフにできる）" },
  { when: "時間未定・終日のシフトの日の朝（6時以降）", what: "本日のシフトがあります（押すと打刻画面が開く）", how: "プッシュ・メール（アカウント設定でオフにできる）" },
  { when: "勤務先が出勤時間を決めた・変えた時", what: "出勤時間が決まりました／変わりました", how: "プッシュ（受け取れない人はメール）" },
  { when: "シフトが取り消されて休みになった時", what: "シフトがなくなりました", how: "プッシュ（受け取れない人はメール）・お知らせ" },
  { when: "会社が業務報告を直してほしい時・直した時", what: "業務報告を直してください／確認してください", how: "プッシュ（受け取れない人はメール）" },
  { when: "応募した募集にお知らせが追加された時", what: "募集のお知らせが追加されました", how: "プッシュ（受け取れない人はメール）" },
  { when: "会社がお知らせを出した時", what: "お知らせの件名", how: "プッシュ（会社が通知すると選んだ時）" },
  { when: "給料明細が発行・修正された時", what: "給料明細が届きました／修正されました", how: "プッシュ" },
  { when: "会社が請求書を作って確認を依頼した時（業務委託の方）", what: "請求書の確認をお願いします", how: "プッシュ・お知らせ" },
  { when: "請求書が承認・差し戻しされた時（業務委託の方）", what: "請求書が承認されました／差し戻されました", how: "プッシュ" },
  {
    when: "退勤して3時間たっても業務報告を出していない時（退勤を押し忘れた日は夜8時）",
    what: "業務報告がまだ提出されていません（1回だけ）",
    how: "プッシュ",
  },
  { when: "毎週月曜の朝（前日までの業務報告に未提出がある時だけ）", what: "未提出の業務報告のまとめ", how: "メール" },
  { when: "毎週月曜の朝（同意していない契約書がある時だけ）", what: "契約書の確認のお願い", how: "メール" },
  { when: "パスワードでログインした時", what: "ログインのお知らせ（心当たりが無ければ会社に連絡）", how: "メール" },
];

function isStandaloneOrPhone() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    window.innerWidth < 640
  );
}

export function StaffHowTo() {
  const router = useRouter();
  function printManual() {
    if (isStandaloneOrPhone()) router.push(pdfViewerHref("/howto/staff-manual.pdf"));
    else window.print();
  }
  return (
    <div className="flex flex-col gap-6 print:block">
      <div className="print-hide flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-serif-jp text-xl font-bold text-primary">使い方</h1>
        <button
          type="button"
          onClick={printManual}
          className="rounded-lg border border-primary px-3 py-1.5 text-xs font-semibold text-primary"
        >
          🖨 印刷・PDFで見る
        </button>
      </div>
      <h1 className="hidden font-serif-jp text-lg font-bold text-primary print:mb-2 print:block">TeeRA 使い方マニュアル（スタッフ用）</h1>
      {SECTIONS.map((s) => (
        <section
          key={s.id}
          id={s.id}
          className={`print-avoid-break rounded-2xl border border-border bg-white/60 p-4 print:mb-3 print:min-h-[84mm] print:rounded-lg print:p-3 ${s.pageBreak ? "print-page-break" : ""}`}
        >
          <h2 className="mb-3 font-serif-jp text-base font-bold text-primary print:mb-1.5">{s.title}</h2>
          <div className="flex gap-4 print:gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={s.image}
              alt={s.title}
              className="w-[38%] max-w-[180px] shrink-0 self-start rounded-xl border border-border print:aspect-[39/56] print:w-[22%] print:max-w-none print:rounded-md print:object-cover print:object-top"
            />
            <div className="min-w-0 flex-1">
              <ol className="list-decimal space-y-2 pl-5 text-sm print:space-y-1 print:pl-4 print:text-[12.5px] print:leading-snug">
                {s.steps.map((step, i) => (
                  <li key={i}>{step}</li>
                ))}
              </ol>
              {s.note ? <p className="mt-3 text-xs text-muted print:mt-1.5 print:text-[11px] print:leading-snug">{s.note}</p> : null}
            </div>
          </div>
        </section>
      ))}
      <section
        id="staff-howto-notifications"
        className="print-avoid-break rounded-2xl border border-border bg-white/60 p-4 print:mb-3 print:rounded-lg print:p-3"
      >
        <h2 className="mb-3 font-serif-jp text-base font-bold text-primary print:mb-1.5">⑪通知が届くタイミング</h2>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full min-w-[480px] border-collapse text-xs print:min-w-0 print:text-[11px]">
            <thead>
              <tr className="border-b border-border text-left text-muted">
                <th className="py-1.5 pr-3 font-semibold">いつ</th>
                <th className="py-1.5 pr-3 font-semibold">内容</th>
                <th className="py-1.5 font-semibold">届き方</th>
              </tr>
            </thead>
            <tbody>
              {NOTIFICATIONS.map((n) => (
                <tr key={n.when + n.what} className="border-b border-border/60 last:border-0 align-top">
                  <td className="py-1.5 pr-3">{n.when}</td>
                  <td className="py-1.5 pr-3 font-semibold text-primary">{n.what}</td>
                  <td className="py-1.5 whitespace-nowrap print:whitespace-normal">{n.how}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-4 rounded-lg bg-background px-3 py-2 text-xs text-muted print:mt-2 print:text-[11px] print:leading-snug">
          <p className="mb-1 font-semibold text-primary">通知が届かない時は</p>
          <ul className="list-disc space-y-0.5 pl-4">
            <li>右上の丸いアイコン→鉛筆マークの「アカウント設定」で、プッシュ通知がオンになっているか確かめる（スマホとパソコンなど、端末ごとにオンにします）</li>
            <li>iPhoneは、Safariで「ホーム画面に追加」したアプリから開いてオンにしないと届きません</li>
            <li>スマホの設定で、TeeRA（またはブラウザ）の通知が許可されているか確かめる</li>
            <li>メールが見当たらない時は、迷惑メールのフォルダも確かめる</li>
          </ul>
        </div>
      </section>
    </div>
  );
}
