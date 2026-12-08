// dev/make-dev-page.mjs — 本番の index.html から dev/index.html を生成する
//   Firebase の読み込みを dev/mock-firebase.js に差し替え、config.js / app.js は親フォルダのものを使う。
//   `npm run dev` が自動で実行する。index.html を編集したら再生成される。
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, '..', 'index.html'), 'utf8');

let out = src
  .replace(/<script src="https:\/\/www\.gstatic\.com\/firebasejs\/[^"]+"><\/script>\s*/g, '')
  .replace('<script src="https://accounts.google.com/gsi/client" async defer></script>', '<!-- dev: Google Identity は読み込まない（カレンダー同期はローカルでは動きません） -->')
  .replace('<script src="https://apis.google.com/js/api.js"></script>', '')
  .replace('<script src="./config.js"></script>', '<script src="./mock-firebase.js"></script>\n  <script src="../config.js"></script>')
  .replace('src="./app.js"', 'src="../app.js"')
  .replace('<title>', '<title>[DEV] ');

if (!out.includes('mock-firebase.js') || !out.includes('../app.js')) {
  console.error('index.html の構造が想定と違います。dev/make-dev-page.mjs の置換ルールを見直してください。');
  process.exit(1);
}
out = `<!-- 自動生成: node dev/make-dev-page.mjs（編集しないでください。元は ../index.html） -->\n` + out;
writeFileSync(join(here, 'index.html'), out);
console.log('dev/index.html を生成しました');
