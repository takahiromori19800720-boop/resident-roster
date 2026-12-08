// dev/check.mjs — app.js の構文チェック（JSX を含む）
//   ブラウザ内 Babel は構文エラーを「読み込み中…」のまま黙って止まる形でしか見せないので、
//   デプロイ前に必ず `npm run check` を通すこと。エラーなら行番号付きで表示される。
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformSync } from '@babel/core';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const targets = ['app.js', 'config.js'];
let ok = true;
for (const f of targets) {
  const code = readFileSync(join(root, f), 'utf8');
  try {
    transformSync(code, { filename: f, presets: [['@babel/preset-react', { runtime: 'classic' }]], sourceType: 'module', babelrc: false, configFile: false });
    console.log(`OK   ${f} (${code.split('\n').length} 行)`);
  } catch (e) {
    ok = false;
    console.error(`NG   ${f}: ${e.message.split('\n')[0]}`);
    if (e.loc) console.error(`     行 ${e.loc.line} 列 ${e.loc.column}`);
  }
}
// config.js の中身も軽く検証
try {
  const sandbox = {};
  new Function('window', readFileSync(join(root, 'config.js'), 'utf8'))(sandbox);
  const c = sandbox.APP_CONFIG;
  for (const k of ['firebase', 'google', 'org', 'rules', 'seedStaff']) if (!c[k]) { ok = false; console.error(`NG   config.js: APP_CONFIG.${k} がありません`); }
  if (c.firebase && !c.firebase.projectId) { ok = false; console.error('NG   config.js: firebase.projectId がありません'); }
  if (c.google && !c.google.calendarId) { ok = false; console.error('NG   config.js: google.calendarId がありません'); }
} catch (e) { ok = false; console.error(`NG   config.js を評価できません: ${e.message}`); }
process.exit(ok ? 0 : 1);
