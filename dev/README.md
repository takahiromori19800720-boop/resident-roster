# dev/ — ローカル開発（本番 Firebase に接続しない）

```bash
npm install
npm run dev        # dev/index.html を生成して http://localhost:5500 を起動
```

ブラウザで http://localhost:5500/dev/ を開く。

- `mock-firebase.js` が Firebase（Firestore・匿名認証）を肩代わりし、データは localStorage（キー `rr_dev_store`）に保存される。右下の「DEV リセット」で初期化。
- 初回は `config.js` の `seedStaff` が投入される。管理者「森 隆浩」でログイン → PIN を適当に設定（例 1234）→ 週末当番・平日当番の「自動下書き」で一通りの動きを見られる。
- カレンダー同期（Google OAuth）だけはローカルでは動かない。Excel 出力は動く。
- `index.html` を変更したら `npm run dev:page` で `dev/index.html` を作り直す（`dev/index.html` は生成物。直接編集しない）。
- push 前に `npm run check`（app.js / config.js の構文チェック）。
