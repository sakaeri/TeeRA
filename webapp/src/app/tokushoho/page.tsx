import type { Metadata } from "next";
import { LegalPage } from "@/components/legal/LegalPage";
import { LEGAL_OPERATOR } from "@/lib/legal";
import { PLAN_LABEL, PLAN_YEN } from "@/lib/domain/plans";
import { teeYenPerUnit } from "@/lib/stripe";

export const metadata: Metadata = { title: "特定商取引法に基づく表記 | TeeRA" };

export default function TokushohoPage() {
  const op = LEGAL_OPERATOR;
  const yen = (n: number) => `${n.toLocaleString("ja-JP")}円`;
  const rows: [string, React.ReactNode][] = [
    ["販売事業者", op.name],
    ["運営責任者", op.representative],
    ["所在地", op.address],
    ["電話番号", op.phone],
    ["メールアドレス", op.email],
    [
      "販売価格",
      <>
        <span className="block">有料プラン（月額）：</span>
        {(Object.keys(PLAN_YEN) as (keyof typeof PLAN_YEN)[]).map((tier) => (
          <span key={tier} className="block pl-3">
            {PLAN_LABEL[tier]}プラン {yen(PLAN_YEN[tier])}
          </span>
        ))}
        <span className="mt-1 block">Tee：1Teeあたり {yen(teeYenPerUnit())}</span>
        <span className="mt-1 block text-muted">※価格は【税込／税抜】の表示です。購入画面にも表示します。</span>
      </>,
    ],
    ["販売価格以外の必要な料金", "インターネットの接続料金・通信料金はお客様のご負担です。銀行振込の場合の振込手数料はお客様のご負担です。"],
    ["お支払い方法", "クレジットカード決済、銀行振込（Teeのみ）"],
    ["お支払いの時期", "クレジットカード：購入時（有料プランは毎月の更新日）にお支払いが確定します。銀行振込：お申し込みから【7日】以内にお振り込みください。"],
    ["サービスの提供時期", "クレジットカード：決済の完了後すぐに使えます。銀行振込：入金を確認した後に使えるようにします。"],
    [
      "返品・キャンセル・解約",
      "サービスの性質上、購入後の返金・キャンセルはお受けしていません。有料プランはいつでも解約でき、解約しても次の更新日の前日まで使えます（日割りでの返金はしません）。Teeは本サービス内でのみ使え、払い戻しはできません。",
    ],
    ["動作環境", "最新版のGoogle Chrome、Safari、Microsoft Edge（パソコン・スマートフォン）"],
  ];
  return (
    <LegalPage
      title="特定商取引法に基づく表記"
      showUpdated={false}
      sections={[
        {
          title: "TeeRA",
          body: (
            <dl className="divide-y divide-border rounded-xl border border-border">
              {rows.map(([k, v]) => (
                <div key={k} className="grid gap-1 px-4 py-3 sm:grid-cols-[12rem_1fr] sm:gap-4">
                  <dt className="font-semibold text-primary">{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          ),
        },
      ]}
    />
  );
}
