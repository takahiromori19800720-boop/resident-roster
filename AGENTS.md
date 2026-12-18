# AGENTS.md — レジデント勤務表（Cursor / AI エージェント向け）

長崎医療センター 総合診療科のレジデント当番表アプリ。人が読む詳細は `HANDOFF.md`（開発）と `README.md`（運用）。

## 構造の前提（変えない）
- ビルドなし。`index.html`（CSS 込み）+ `app.js`（React 18 + JSX、ブラウザ内 Babel で変換）+ `config.js` を GitHub Pages がそのまま配信する。
- `app.js` は `import`/`require` を使わない1ファイル。React は `window.React`、Firebase は compat API（`firebase.firestore()`）、ライブラリは CDN の `<script>`。
- データは Firestore の `rr_staff` と `rr_months` だけ。`rr_` 以外のコレクションには触らない（同じ Firebase プロジェクトを別アプリと共有）。
- 書き込みは `writeEntries()` と `patchMonth()` を経由する。直接 `set/update` を増やさない。

## 作業の仕方
- 動作確認はローカルの `dev/`（`npm run dev` → http://localhost:5500/dev/）で行う。本番 Firestore に接続した状態で試し書きしない。
- 変更後は `npm run check` を通してから push（構文エラーはブラウザでは「読み込み中…」のまま止まるだけで分からない）。
- `index.html` を変えたら `npm run dev:page` で `dev/index.html` を再生成。`dev/index.html` は編集しない。
- UI 文言は日本語。「スタッフ」ではなく「レジデント」（例外：引き継ぎ資料の用語「スタッフ枠リーダー」）。

## 業務ルール（コードの判断基準。変える前に労務委員会に確認）
- 週末当番①②は金土日を同じ2人が通し。①はみどり兼任（大村市在住者 = `omura`）。②は①と別チーム。2週連続は注意（黄）止まり。外来期間は最初と最後の週末だけ当番可。真ん中の週末は不可。祝日・連休・年末年始は②を複数人にできる。
- 平日当番は月〜木1日1人。外来期間・当直明け・スタッフ枠リーダー・✖の人は除外。木曜当直の人はその週末に入れない。
- 中澤は月曜・外来チーム。浦上は第2土日・希望者全員で年間均等。記念は第1土曜・希望者のみ・週末当番と重複不可。
- 祝日①②、GW・SW・年末年始は別枠（自動下書き対象外）。
- 締切（前月15日）後はレジデント本人は変更不可、管理者のみ可。

## やってはいけない
- Firestore のデータ移行やコレクション名の変更を、本番データのバックアップなしに行う。
- `config.js` の Firebase 設定・OAuth クライアント ID・カレンダー ID を勝手に変える。
- 祝日判定（`getHolidays`）や自動下書きのスコアを、根拠なく変える。
