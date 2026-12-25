# 自動の確認（guards）

壊れると困る3つだけを、総当たりで確かめます。PRを出した時と、mainに入った時にGitHubで動きます。

| ファイル | 確かめること |
| --- | --- |
| `access.mjs` | 会社・スタッフの操作（server action）を全部、他社の人・依頼主・別チームの人などで呼び、変えられない・見えないこと |
| `leak.mjs` | 全部の画面と、押した時に読み込むデータに、見えてはいけない文字・金額が入っていないこと |
| `money.mjs` | 請求書・給料明細・業務委託の請求書をいろいろな順番で操作し、二重請求・二重払い・Teeのずれ・気づけない抜けが無いこと |

## 手元で動かす

名前が `_guard` で終わる、消えてよいローカルのDBが要ります（中身は毎回消えます）。

```bash
export DATABASE_URL=postgresql://postgres@localhost:5432/teera_guard
npx prisma migrate deploy
npm run guard -- scripts/guards/access.mjs                  # 後ろに操作の名前を付けると、それだけ
npm run guard -- scripts/guards/leak.mjs
npm run guard -- scripts/guards/money.mjs --seed 12         # 失敗した「種」をもう一度
```

## 失敗した時

- **穴**：アプリの方を直します。
- **わざとできるようにした**：`_expected.mjs`（操作）か `_expected-pages.mjs`（見えるもの）に、理由と一緒に足します。
- **「何のIDか分かりません」「確認になっていません」**：新しい操作に渡す引数を `_args.mjs` に、足りないデータを `_world.mjs` に足します。
