# レジデント勤務表 — 開発引き継ぎ書

長崎医療センター 総合診療科 労務委員会のレジデント時間外勤務（週末当番・平日オンコール・外勤）を作成・配布するための Web アプリです。
この文書は **開発を引き継ぐ人向け**（Cursor などのエディタでコードを触る前提）です。運用者向けの説明は `README.md` にあります。

- 公開 URL: https://takahiromori19800720-boop.github.io/resident-roster/
- リポジトリ: GitHub `takahiromori19800720-boop/resident-roster`（`main` ブランチの直下を GitHub Pages で公開）
- バックエンド: Firebase プロジェクト `duty-roster-nmc`（Firestore + 匿名認証）
- カレンダー: Google カレンダー「NMC レジデント当番」（ID は `config.js` の `google.calendarId`）

---

## 1. まず押さえること

1. **ビルドなしの静的サイト**です。`index.html` + `app.js`（JSX）+ `config.js` の3ファイルを GitHub Pages がそのまま配信し、JSX はブラウザ内の Babel Standalone が実行時に変換します。`npm run dev` や `npm run check` は開発補助であって、デプロイに Node は要りません。
2. **Firestore は本番データが1つだけ**です。ステージング環境はありません。開発中は必ず `dev/`（本番に接続しないモック）で動作確認してください。
3. Firebase プロジェクト `duty-roster-nmc` は、同じ作者の別アプリ「休日当番 Roster」（リポジトリ `duty-roster`）と**共有**しています。このアプリが使うコレクションは `rr_` で始まる `rr_staff` と `rr_months` だけで、それ以外のコレクションには触らないでください。
4. 認証は「名前を選ぶ」方式です（匿名認証でデータアクセス、本人確認は任意の PIN）。院内の信頼で運用する前提で、Firestore ルールも匿名ユーザー全員に読み書きを許しています。

---

## 2. ファイル構成

```
index.html          ページ本体。<style>（全 CSS）と CDN スクリプトの読み込み。app.js を text/babel で読む
app.js              アプリ本体（約1,600行・React 18・JSX）。ロジックも UI もここ
config.js           設定（Firebase 設定値、Google OAuth クライアント、カレンダー ID、ルール定数、初期レジデント）
README.md           運用者向けの使い方・公開手順・トラブルシュート
HANDOFF.md          この文書
AGENTS.md           Cursor / AI エージェント向けの短い規約（.cursor/rules/ にも同じ内容）
package.json        npm run dev / check 用（devDependencies のみ）
dev/
  mock-firebase.js  本番に繋がない Firestore / Auth のモック（localStorage に保存）
  make-dev-page.mjs index.html から dev/index.html を生成（Firebase をモックに差し替え）
  index.html        生成物。手で編集しない
  check.mjs         app.js / config.js の構文チェック
  README.md         ローカル実行手順
```

### 外部依存（すべて CDN、`index.html` に列挙）

| ライブラリ | 用途 | 備考 |
|---|---|---|
| React 18.3.1 / ReactDOM（unpkg, UMD） | UI | `React.createElement` ベース。JSX は Babel が変換 |
| @babel/standalone 7.24.7（unpkg） | ブラウザ内 JSX 変換 | 初回表示が数秒かかる主因（後述） |
| firebase 10.12.2 **compat**（gstatic） | Firestore / Auth | `firebase.firestore()` のコンパット API。モジュラー API ではない |
| Google Identity Services + gapi（calendar v3） | カレンダー同期 | OAuth トークンは implicit flow（毎回同意画面が出ることがある） |
| xlsx-js-style 1.2.0（jsDelivr） | 当番シフト Excel（セルの色付き） | SheetJS 互換 API + `cell.s` でスタイル |
| html2canvas 1.4.1 / jsPDF 2.5.2（jsDelivr） | 月間勤務表 PDF | 氏名×日付の色付き表を画像化して、月〜木と金〜日に分けた A4 縦で保存 |
| BIZ UDPGothic（Google Fonts） | 表示フォント | |

---

## 3. データモデル（Firestore）

### `rr_staff/{id}` — レジデント1人につき1ドキュメント

| フィールド | 型 | 意味 |
|---|---|---|
| `id` | string | ドキュメント ID と同じ（`r00` … または `r` + 36進タイムスタンプ） |
| `name` | string | 表示名 |
| `email` | string | メモ用（認証には使わない） |
| `role` | `'admin'` / `'staff'` | 管理者権限 |
| `status` | `'active'` / `'inactive'` | 退職・非表示は `inactive`（履歴は残る） |
| `noDuty` | bool | 当番対象外（指導医・管理者など）。候補・表示から外れる |
| `extOnly` | bool | 外勤のみ。勤務表には残るが、週末当番・平日オンコール・祝日当番の候補から外れる。中澤・浦上・記念は対象のまま |
| `omura` | bool | みどりグループ希望（大村市在住者のみ）。週末①（`MIDORI` スロット）の候補条件 |
| `urakami` | bool | 浦上病院希望。**未定義は希望ありとして扱う**（`wantsUrakami`） |
| `ueda` | bool | 上田記念クリニック希望（第1土曜 AM の候補条件） |
| `startYm` / `endYm` | `'YYYY-MM'` or `''` | 在籍期間。外れた月は表示されない |
| `leaveStartYm` / `leaveEndYm` | `'YYYY-MM'` or `''` | 一時的にシフトから外す期間（勤務移動・出産など）。削除や退職ではない。終了が空なら戻すまで外れる。自動下書きの候補から外れ、勤務表では「シフト外」と表示する |
| `colorIndex` | number | アバター色と並び順 |
| `pinHash` | string | PIN の SHA-256（`resident-roster:{id}:{pin}` をハッシュ）。無ければ未設定 |
| `pinSetAt` / `pinByAdmin` | number / bool | PIN 設定時刻・管理者が仮 PIN を設定したか |
| `profileDone` | bool | 初回の「自分の設定」（希望する外勤先）を済ませたか |
| `createdAt` | number | 作成時刻 |

初期データは `config.js` の `seedStaff` にあり、**サーバーから読んだ `rr_staff` が空のときだけ**アプリ起動時に書き込まれます（`seedStaffIfServerEmpty`）。通信できずに空に見えた場合は書き込みません。既存の `r00`〜 があるときは上書きしません。

### `rr_months/{YYYY-MM}` — 月ごとに1ドキュメント

| フィールド | 型 | 意味 |
|---|---|---|
| `cells` | `{ [staffId]: { [day: '1'..'31']: code } }` | その日の割当コード（下記）。空は未割当 |
| `ng` | `{ [staffId]: { [day]: true } }` | ✖ 入れない日（本人入力） |
| `wish` | `{ [staffId]: { [day]: true } }` | ◎ とても希望（本人入力）。無印は ○ 可 |
| `teams` | `{ [staffId]: 'A'\|'B'\|'C'\|'D'\|'E'\|'F' }` | チーム（週末①②は別チーム） |
| `leaders` | `{ [staffId]: true }` | スタッフ枠リーダー（平日当番免除） |
| `special` | `{ [satKey: 'YYYY-MM-DD']: bool }` | 週末ブロックを別枠にする手動上書き（未定義なら GW/SW/年末年始を自動判定） |
| `submitted` | `{ [staffId]: timestamp }` | 「この月の入力を完了する」を押した人 |
| `confirmed` / `confirmedAt` | bool / number | 月の確定（確定時にカレンダー同期） |
| `locked` | `{ [staffId]: { [day]: code } }` | 枠の確定。`locked[sid][day] === cells` のコードのときだけ確定。無い・不一致は下書き |
| `deadline` | `'YYYY-MM-DD'` | 締切の月別上書き（無ければ前月 `rules.deadlineDay` 日） |
| `updatedAt` | number | 最終更新 |

書き込みは `writeEntries(entries)`（`cells` を `set merge` でまとめて更新）と `patchMonth(ym, patch)`（任意フィールドを `set merge`）の2本に集約されています。`FieldValue.delete()` で個別キーを消します。

### 割当コード（`CODES`）

| code | 表示 | 分類 | 入力者 |
|---|---|---|---|
| `toban` | 当番 | 平日オンコール（月〜木・1日1人） | 管理者（自動下書き可） |
| `w1` / `w2` | 週末①/② | 金土日を通しで同じ2人。`w1` はみどり兼任（`rules.midoriSlot` で変更可）。祝日・連休・年末年始は `w2` を複数人にできる | 管理者（自動下書き可） |
| `h1` / `h2` | 祝日①/② | 祝日当番。`h1` はみどり兼任。`h2` は複数人にできる（土日や年末年始に入れた場合も同じ） | 管理者 |
| `nakazawa` | 中澤 | 毎週月曜・外来チーム | 管理者（自動下書き可） |
| `urakami` | 浦上 | 第2土日・全員で年間均等 | 管理者（自動下書き可） |
| `kinen` | 記念 | 第1土曜 AM・希望者のみ | 管理者（自動下書き可） |
| `gairai` | 外来 | 外来チーム期間。平日当番から除外。週末当番は2週連続回避が最優先。前後の週末は可。中日は他に候補がいないときだけ可。前後と中日は注意 | 本人（マイ予定の範囲入力） |
| `tochoku` | 当直 | 翌日に `ake` を自動付与 | 本人 |
| `ake` | 明け | 当直明け。平日当番不可 | 自動 |
| `yakan` | 夜間初期 | 夜間急患センター（翌日も勤務） | 本人 |
| `gsapo` | 外サポ | 外来サポート（翌日も勤務）。表示名は外サポ | 本人 |

`DUTY_CODES`（当番類。通常は1日1人枠。祝日・連休の②だけ複数人可。本人は変更不可）と `SELF_CODES`（本人が入力する病院勤務）の2つの配列が権限や排他の判定に使われます。`codeLabel('junya')` が「外サポ」を返すのは、旧データ（準夜と外サポを分けていた時期）の互換のためです。外来の日にも ✖ を付けられ、中澤・浦上の候補から外れます。

---

## 4. 業務ルールと実装箇所（すべて `app.js`）

| ルール | 実装 |
|---|---|
| 週末当番は金土日を同じ①②が通しで担当、①はみどり兼任（大村在住）、②は①と別チーム、2週連続は注意で、回避が最優先。外来の前後の週末は別チーム同士なら可。同じチームで外来の前後の週末には入れない。中日は他に候補がいないときだけ可。前後と中日は注意（月またぎも同じ）。祝日・連休・年末年始は②を複数人にできる | `weekendBlocks()` でブロック化、`validate()` の weekend 節、`draftWeekends()`、`gairaiWeekendBetween()`、`gairaiWeekendEdge()`、`sameTeamGairaiEdge()`、`allowsMultiW2()` |
| 平日当番は月〜木1日1人。外来期間・当直明け・スタッフ枠リーダー・✖は除外。前日と同じ人を避ける | `isTobanDay()`, `draftMonth()`, `validate()` の per-day 節 |
| 木曜当直の人はその週末の当番に入れない（金曜の申し送り） | `tochokuBefore(months, 金曜, sid)` |
| 当直 → 翌日「明け」を自動付与・解除 | `App` 内の `actions.setCell`（翌日が空欄のときだけ付与） |
| 中澤は月曜・外来チームから。浦上は第2土日・希望者全員で年度回数の少ない順。記念は第1土曜・希望者のみ・週末当番と重複不可 | `draftMonth()`, `validate()` |
| 祝日①②は別枠。GW・SW・年末年始は週末も平日も別枠（自動下書き対象外）。②は複数人可。別枠と祝日の祝日当番は「祝日以外」にしない。祝日当番の外来は注意。状態欄は違反があるとき違反だけ出す | `getHolidays()`, `specialWindows()`, `isSpecialWeekday()`, `HolidayPanel`, `holidayDutyDayOk()`, `shownIssues()` |
| 公平性は年度（4〜3月）集計。自動下書きの比較は週末①②を土曜で1回。集計の表示は土日で2回。祝日①②は1日1回。①合計は週末①＋祝日①、②合計は週末②＋祝日②、①＋②合計はその和 | `countsFor()`, `StatsPanel` |
| 締切（前月15日、月別上書き可）を過ぎるとレジデントは変更不可 | `deadlineOf()`, `isPastDeadline()`, `MyPanel` / `GridView` のガード |
| 本人の ✖/◎ は本人と管理者にしか見えない | `GridView` の `showPrivate` |
| PIN：`rules.requirePin` が `'admin'`（既定）なら管理者のみ、`'all'` で全員 | `needsPin()`, `PinModal`, `pinHash()` |
| 祝日は計算で求める（振替休日・国民の休日も対応。春分・秋分は近似式） | `getHolidays()`（年ごとにキャッシュ） |

手入力も自動下書きも、最初は下書きです。枠の「確定」を押したものだけ `locked` に入り、自動下書きでは入れ替わりません。確定した枠も手では消せます。自動下書きは確定枠を残し、空欄と下書きを入れ直します。乱択（`shuffle`）→ スコア順（回数・直近・◎希望）で候補を選びます。前の週末に入った人を先に外します。連続を避けた候補の中では、外来の中日を、ほかに入れる人がいれば外します。外来の前後の週末は別チーム同士なら入れます。同じチームで外来の前後の週末には入れません。前後と中日に入ったときは注意を出します。そのあとで別チームを優先します。その次に、祝日当番（GW・SW・年末年始を除く）や浦上が前の週か次の週にある人を、外せるときだけ外します。年度を通して在籍しシフト外のない人について、入れる枠の週末①または週末②が少ない人を優先し、その次に週末①と週末②の合計が少ない人を優先します。祝日の回数はこの比較に含めません。同じ月の週末当番が少ない人は、そのあとで選びます。外来の日に当番や中澤などが入ったあとで外すと、その日は外来に戻します。連続を避けられる人が同チームしかいないときは同チームを入れ、連続を避けられないときだけ前の週末の人から別チームを選びます。平日当番は前日が当番・週末当番・祝日当番の人を外し、同じ週にまだ平日当番が入っていない人を優先します。どちらも、外すと候補がいなくなる日は埋めます。月の「この月を確定」（カレンダー同期）とは別です。

---

## 5. 画面構成（タブ）と主要コンポーネント

| タブ | コンポーネント | 対象 |
|---|---|---|
| マイ予定 | `MyPanel`（+ `ProfileModal`, `HospitalChecks`） | 全員。1 外来期間 → 2 当直・夜間初期・外サポ → 3 ○◎✖ の3段階入力、入力完了ボタン、自分の設定（外勤先・PIN変更） |
| 勤務表 | `GridView` | 全員閲覧。管理者はセルをタップして割当（ピッカー）、チーム/リーダー設定、確定、当番シフト Excel、勤務表 PDF、カレンダー同期 |
| 週末当番 | `WeekendPanel` | 3か月分のブロック一覧。自動下書き、記念・浦上の選択、別枠チェック |
| 平日当番 | `WeekdayPanel` | 1か月分。自動下書き、中澤の選択 |
| 祝日・連休 | `HolidayPanel` | 祝日①②、別枠の週末①②、連休中の平日の週末①②を日ごとに。勤務表で祝日①②を入れた日も祝日当番として出す。②は追加で複数人 |
| 集計 | `StatsPanel` | 年度ごとの回数。①合計・②合計・①＋②合計を出す |
| レジデント | `StaffPanel`（+ `StaffModal`） | 一覧・追加・編集・削除、PIN リセット/初期 PIN、管理者権限の移譲 |
| 提出状況 | `StatusPanel` | 管理者のみ。入力完了/途中/未入力、締切の変更 |

状態は `App` が一括で持ち（`staff`, `months` を `onSnapshot` でリアルタイム購読）、各パネルには `common = { ym, setYm, months, staff, user, isAdmin, push }` と `actions` を渡しています。通知は `useToast()` の `push(msg, type)`。

---

## 6. 開発の進め方

### ローカルで動かす（本番データに触れない）

```bash
git clone https://github.com/takahiromori19800720-boop/resident-roster.git
cd resident-roster
npm install
npm run dev        # dev/index.html を生成して http://localhost:5500 を起動
```

ブラウザで **http://localhost:5500/dev/** を開きます。`dev/mock-firebase.js` が Firebase を肩代わりし、データはブラウザの localStorage に保存されます（右下の赤い「DEV」バッジでリセット可）。`config.js` の `seedStaff` が初回に投入されるので、最初から11人分のログイン一覧が出ます。カレンダー同期だけはローカルでは動きません。

`app.js` を編集したらブラウザをリロードするだけです（ビルド不要）。`index.html` を編集したら `npm run dev:page` で `dev/index.html` を作り直してください。

### 変更を確認する

```bash
npm run check      # app.js / config.js の構文チェック（JSX 対応・行番号付き）
```

ブラウザ内 Babel は構文エラーを「読み込み中…」のまま止まる形でしか見せないので、**push 前に必ず通してください**。あわせて `dev/` で「管理者でログイン → 週末当番の自動下書き → 平日当番の自動下書き → 勤務表 → 確定」の一連を手で流すのが最低限の動作確認です。

### デプロイ

`main` に push すると GitHub Pages が1〜2分で反映します。ブラウザキャッシュが強いので、確認はハードリロード（Mac: Cmd+Shift+R）かシークレットウィンドウで。

今までは作者が GitHub の Web UI でファイルを1つずつ差し替えていました（上書きアップロードが HTTP 400 になるため Delete → Upload の手順）。Cursor + git なら通常の `git commit && git push` で問題ありません。

### 本番データを直接見る・直す

Firebase コンソール → Firestore Database → `rr_staff` / `rr_months`。緊急時（例：唯一の管理者が PIN を忘れた）は `rr_staff/r00` の `pinHash` フィールドを削除すると次回ログインで再設定になります。本番の `rr_months` を手で編集する前に、必ずドキュメント全体をコピーして控えてください（Undo はありません）。

---

## 7. 権限の引き継ぎチェックリスト（現オーナー → 新担当）

| 対象 | やること | 場所 |
|---|---|---|
| GitHub | 新担当を Collaborator に追加（または新担当のアカウントへ Transfer） | リポジトリ → Settings → Collaborators |
| Firebase | 新担当の Google アカウントを「編集者」として追加 | Firebase コンソール → プロジェクトの設定 → ユーザーと権限 |
| Firestore ルール | 期限付きのテストモードになっていないか確認（期限切れで全停止する） | Firestore Database → ルール。現状は `allow read, write: if request.auth != null;` 相当 |
| Google Cloud OAuth | カレンダー同期を実行する人の Gmail を「テストユーザー」に追加。別オリジンでホストするなら「承認済みの JavaScript 生成元」に追加 | Google Cloud コンソール → プロジェクト `duty-roster-nmc` → Google Auth Platform |
| Google カレンダー | 「NMC レジデント当番」の編集権限（予定の変更）を同期実行者に付与 | Google カレンダー → 設定と共有 |
| アプリ内 | 新担当を管理者に追加（必要なら旧管理者を解除） | アプリ → レジデント → 管理者権限の移譲 |
| 既存アプリ duty-roster | Firebase を共有しているので、Firestore ルールや Auth 設定を変えるときは両方への影響を確認 | |

---

## 8. 既知の課題・バックログ

1. **GitHub 上の `app.js` は、この引き継ぎ一式の `app.js` より1つ古い**（「レジデント」→ 編集 →「初期PINを設定」ボタンが無い版）。最初の作業として、この一式をそのまま push してそろえてください。
2. **初回表示が約6秒**かかる（Babel の実行時変換 ≈100KB + Firebase 接続）。スマホではさらに長く「読み込み中…」に見える。対策案：`@babel/cli` で `app.compiled.js` を生成して `index.html` から通常の `<script>` で読む（最小の変更）、または Vite + React に移行する（大きい変更）。
3. **PIN は簡易認証**。ハッシュをクライアントで照合するだけで、Firestore ルールは匿名ユーザー全員に読み書きを許可している。本気で守るなら Firebase Auth の Google ログイン + ルールで本人ドキュメントのみ書き込み可にする。
4. **管理者が1人で PIN を忘れるとアプリ内では復旧できない**（§6 の Firestore 直接操作で対応）。管理者を常に2人以上にする運用を推奨。
5. **Google OAuth がテストモード**（テストユーザー登録が必要・上限100人）。本番公開審査を通すか、同期実行者を管理者に限定して運用する。
6. **CDN 依存**（unpkg / jsDelivr / gstatic）。unpkg 障害時はアプリが開かない。`vendor/` にコピーして自前配信するとより堅牢。
7. **カレンダー同期は1日1イベント**（`extendedProperties.private.app = 'resident-roster'` で自アプリのイベントを識別し、更新・削除）。個人ごとのイベント分割や個人カレンダーへの配信は未実装。
8. **祝日計算**は式ベース。法改正（新しい祝日・一時的な移動）には `getHolidays()` の修正が必要。
9. Excel の「当番シフト」は研修医列が空欄（研修医分は別部門が管理）。研修医の当番も扱うなら `exportTobanSheet()` に列を足す。バックアップ列は無い。
10. 単体テストは無い。`dev/` + 手動確認のみ。ロジック（`validate` / `draftWeekends` / `draftMonth` / `getHolidays` / `countsFor`）は Firestore に依存しない純粋関数なので、Node でテストを書きやすい構造にはなっている（`/* ===================== UI ===================== */` の行より上。Firestore への書き込みはその下の `writeEntries` / `patchMonth` に集約）。

---

## 9. 設定値（`config.js`）

| キー | 既定 | 意味 |
|---|---|---|
| `rules.midoriSlot` | `'w1'` | みどり兼任が入る週末スロット（`'w1'` / `'w2'`） |
| `rules.holidaySlots` | `2` | 祝日当番の人数（1 or 2） |
| `rules.deadlineDay` | `15` | 前月◯日が締切 |
| `rules.silverWeekMinDays` | `4` | 敬老の日を含む連休がこの日数以上なら別枠（SW） |
| `rules.requirePin` | `'admin'` | PIN を求める範囲（`'admin'` / `'all'` / `'none'`） |
| `google.calendarId` | （専用カレンダー） | 同期先 |
| `seedStaff` | 11名 | サーバー上の `rr_staff` が空のときの初期データ |

`config.js` の Firebase 設定値（apiKey など）は Web アプリ用の公開キーで、秘密情報ではありません（アクセス制御は Firestore ルール側）。
