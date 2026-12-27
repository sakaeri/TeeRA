# 自動の確認（guards）

壊れると困る所だけを確かめます。PRを出した時と、mainに入った時にGitHubで動きます。

| ファイル | 確かめること |
| --- | --- |
| `access.mjs` | 会社・スタッフの操作（server action）を全部、他社の人・依頼主・別チームの人などで呼び、変えられない・見えないこと |
| `leak.mjs` | 全部の画面と、押した時に読み込むデータに、見えてはいけない文字・金額が入っていないこと |
| `money.mjs` | 請求書・給料明細・業務委託の請求書をいろいろな順番で操作し、二重請求・二重払い・Teeのずれ・気づけない抜けが無いこと |
| `calc.sh` | 給料・請求の計算（残業・土日祝・端数・手当・控除・単価の変更など）が、決まった金額と合うこと。「ログイン」は、ログイン・登録・パスワード・メールアドレスの変更・ログアウトの守り。「お知らせ」は、スタッフへのお知らせ・通知・給料明細が届くことと、販促品。中身は `scripts/smoke-*.mjs` |

## 手元で動かす

名前が `_guard` で終わる、消えてよいローカルのDBが要ります（中身は毎回消えます）。

```bash
export DATABASE_URL=postgresql://postgres@localhost:5432/teera_guard
npx prisma migrate deploy
npm run guard -- scripts/guards/access.mjs                  # 後ろに操作の名前を付けると、それだけ
npm run guard -- scripts/guards/leak.mjs
npm run guard -- scripts/guards/money.mjs --seed 12         # 失敗した「種」をもう一度
bash scripts/guards/calc.sh 給料 overtime                   # DBは自分で作る。後ろのテストの名前は無くてもよい
```

## 失敗した時

- **穴**：アプリの方を直します。
- **わざとできるようにした**：`_expected.mjs`（操作）か `_expected-pages.mjs`（見えるもの）に、理由と一緒に足します。
- **「何のIDか分かりません」「確認になっていません」**：新しい操作に渡す引数を `_args.mjs` に、足りないデータを `_world.mjs` に足します。
- **計算の答え合わせ**：金額が違う時はアプリの方を直します。画面の言葉やボタンを変えて失敗した時は、テストの方を今の画面に合わせます（金額の期待値は変えない）。
