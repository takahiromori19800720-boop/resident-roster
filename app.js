/* ============================================================
   レジデント勤務表 — アプリ本体
   ============================================================
   - Firebase Firestore (rr_staff / rr_months) で共有
   - Google Calendar API で共有カレンダーへ同期
   - SheetJS でブラウザ内 Excel 生成
   - JSX は index.html の Babel Standalone がブラウザ内で変換
   ============================================================ */

const { useState, useEffect, useMemo, useRef, Fragment } = React;
const CONFIG = window.APP_CONFIG;
const RULES = Object.assign({ midoriSlot: 'w1', holidaySlots: 2, deadlineDay: 15, silverWeekMinDays: 4, requirePin: 'admin' }, CONFIG.rules || {});
const needsPin = (s) => RULES.requirePin === 'all' || (RULES.requirePin === 'admin' && s.role === 'admin');

/* ───────── Firebase ───────── */
firebase.initializeApp(CONFIG.firebase);
const db = firebase.firestore();
const FV = firebase.firestore.FieldValue;
const staffCol  = () => db.collection('rr_staff');
const monthsCol = () => db.collection('rr_months');

/* ───────── Codes ───────── */
const CODES = {
  toban:    { label: '当番',   group: 'duty',  note: '平日オンコール（月〜木）' },
  w1:       { label: '週末①', group: 'duty',  note: '週末当番①（金土日）' },
  w2:       { label: '週末②', group: 'duty',  note: '週末当番②（金土日）' },
  h1:       { label: '祝日①', group: 'duty',  note: '祝日当番①' },
  h2:       { label: '祝日②', group: 'duty',  note: '祝日当番②' },
  nakazawa: { label: '中澤',   group: 'ext',   note: '中澤病院（毎週月曜・外来チーム）' },
  urakami:  { label: '浦上',   group: 'ext',   note: '浦上病院（第2土日 日当直・全員で年間均等）' },
  kinen:    { label: '記念',   group: 'ext',   note: '上田記念病院（第1土曜午前・希望者）' },
  gairai:   { label: '外来',   group: 'fixed', note: '外来チーム期間' },
  tochoku:  { label: '当直',   group: 'fixed', note: '当直（当直表より）' },
  ake:      { label: '明け',   group: 'fixed', note: '当直明け' },
  yakan:    { label: '夜間初期', group: 'fixed', note: '夜間急患センター（翌日も勤務）' },
  gsapo:    { label: '外サポ', group: 'fixed', note: '外来サポート（翌日も勤務）' },
};
const SELF_CODES = ['tochoku', 'yakan', 'gsapo'];   // 各自が入力する病院勤務（外来期間はマイ予定の外来モードで入力）
const DUTY_CODES = ['toban', 'w1', 'w2', 'h1', 'h2', 'nakazawa', 'urakami', 'kinen'];
const codeLabel = (c) => (c === 'junya' ? '外サポ' : CODES[c]?.label || c);
const MIDORI = RULES.midoriSlot === 'w2' ? 'w2' : 'w1';
const OTHER_W = MIDORI === 'w1' ? 'w2' : 'w1';
const MIDORI_H = MIDORI === 'w1' ? 'h1' : 'h2';               // 祝日のみどり兼任スロット

/* ───────── Date helpers ───────── */
const pad2 = (n) => String(n).padStart(2, '0');
const ymOf = (y, m) => `${y}-${pad2(m + 1)}`;              // m: 0-based
const parseYm = (ym) => { const [y, m] = ym.split('-').map(Number); return { y, m: m - 1 }; };
const addMonths = (ym, k) => { const { y, m } = parseYm(ym); const d = new Date(y, m + k, 1); return ymOf(d.getFullYear(), d.getMonth()); };
const daysInMonth = (y, m) => new Date(y, m + 1, 0).getDate();
const dateKey = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const fromKey = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const ymOfKey = (k) => k.slice(0, 7);
const dayOfKey = (k) => Number(k.slice(8, 10));
const addDays = (d, k) => { const x = new Date(d); x.setDate(x.getDate() + k); return x; };
const keyPlus = (k, n) => dateKey(addDays(fromKey(k), n));
const dowJP = ['日', '月', '火', '水', '木', '金', '土'];
const dowOfKey = (k) => fromKey(k).getDay();
const fmtYm = (ym) => { const { y, m } = parseYm(ym); return `${y}年${m + 1}月`; };
const fmtMd = (k) => `${Number(k.slice(5, 7))}/${Number(k.slice(8, 10))}(${dowJP[dowOfKey(k)]})`;
const monthKeys = (ym) => { const { y, m } = parseYm(ym); const n = daysInMonth(y, m); return Array.from({ length: n }, (_, i) => `${ym}-${pad2(i + 1)}`); };
const rangeYms = (startYm, n) => Array.from({ length: n }, (_, i) => addMonths(startYm, i));
const deadlineOf = (ym, months) => months?.[ym]?.deadline || `${addMonths(ym, -1)}-${pad2(RULES.deadlineDay)}`;
const isPastDeadline = (ym, months) => dateKey(new Date()) > deadlineOf(ym, months);
const fiscalYearOf = (ym) => { const { y, m } = parseYm(ym); return m >= 3 ? y : y - 1; };
const fiscalMonths = (fy) => rangeYms(`${fy}-04`, 12);

/* ───────── Japanese holidays ───────── */
const _hCache = {};
function getHolidays(year) {
  if (_hCache[year]) return _hCache[year];
  const h = {};
  h[`${year}-01-01`] = '元日';
  h[`${year}-02-11`] = '建国記念の日';
  h[`${year}-02-23`] = '天皇誕生日';
  h[`${year}-04-29`] = '昭和の日';
  h[`${year}-05-03`] = '憲法記念日';
  h[`${year}-05-04`] = 'みどりの日';
  h[`${year}-05-05`] = 'こどもの日';
  h[`${year}-08-11`] = '山の日';
  h[`${year}-11-03`] = '文化の日';
  h[`${year}-11-23`] = '勤労感謝の日';
  const nthMon = (m, n) => { const first = new Date(year, m - 1, 1).getDay(); return ((8 - first) % 7) + 1 + (n - 1) * 7; };
  h[`${year}-01-${pad2(nthMon(1, 2))}`]  = '成人の日';
  h[`${year}-07-${pad2(nthMon(7, 3))}`]  = '海の日';
  h[`${year}-09-${pad2(nthMon(9, 3))}`]  = '敬老の日';
  h[`${year}-10-${pad2(nthMon(10, 2))}`] = 'スポーツの日';
  const shun = Math.floor(20.8431 + 0.242194 * (year - 1980) - Math.floor((year - 1980) / 4));
  const shu  = Math.floor(23.2488 + 0.242194 * (year - 1980) - Math.floor((year - 1980) / 4));
  h[`${year}-03-${pad2(shun)}`] = '春分の日';
  h[`${year}-09-${pad2(shu)}`]  = '秋分の日';
  Object.keys(h).slice().forEach(k => {                       // 振替休日
    const date = fromKey(k);
    if (date.getDay() === 0) {
      let next = addDays(date, 1);
      while (h[dateKey(next)]) next = addDays(next, 1);
      h[dateKey(next)] = '振替休日';
    }
  });
  const isNamed = (k) => h[k] && h[k] !== '振替休日';        // 国民の休日
  for (let m = 0; m < 12; m++) {
    for (let d = 1; d <= daysInMonth(year, m); d++) {
      const key = `${year}-${pad2(m + 1)}-${pad2(d)}`;
      if (h[key]) continue;
      if (isNamed(keyPlus(key, -1)) && isNamed(keyPlus(key, 1))) h[key] = '国民の休日';
    }
  }
  _hCache[year] = h;
  return h;
}
const holidayName = (k) => getHolidays(Number(k.slice(0, 4)))[k] || null;
const isHolidayKey = (k) => !!holidayName(k);
const isOffKey = (k) => { const w = dowOfKey(k); return w === 0 || w === 6 || isHolidayKey(k); };
const isWeekdayHoliday = (k) => { const w = dowOfKey(k); return w >= 1 && w <= 5 && isHolidayKey(k); };
const isTobanDay = (k) => { const w = dowOfKey(k); return w >= 1 && w <= 4 && !isHolidayKey(k); };
const isSpecialWeekday = (k) => { const w = dowOfKey(k); return w >= 1 && w <= 5 && !isHolidayKey(k) && !!specialNameOf(k); };   // GW・年末年始の平日（個別設定）

/* ───────── 別枠 (GW / SW / 年末年始) ───────── */
const _sCache = {};
function specialWindows(year) {
  if (_sCache[year]) return _sCache[year];
  const extend = (start, end) => {
    while (isOffKey(keyPlus(start, -1))) start = keyPlus(start, -1);
    while (isOffKey(keyPlus(end, 1))) end = keyPlus(end, 1);
    return { start, end };
  };
  const out = [];
  out.push({ name: 'GW', ...extend(`${year}-04-29`, `${year}-05-05`) });
  out.push({ name: '年末年始', ...extend(`${year}-12-29`, `${year + 1}-01-03`) });
  const keiro = Object.keys(getHolidays(year)).find(k => getHolidays(year)[k] === '敬老の日');
  if (keiro) {
    const sw = extend(keiro, keiro);
    const len = Math.round((fromKey(sw.end) - fromKey(sw.start)) / 86400000) + 1;
    if (len >= RULES.silverWeekMinDays) out.push({ name: 'SW', ...sw });
  }
  _sCache[year] = out;
  return out;
}
function specialNameOf(k) {
  const y = Number(k.slice(0, 4));
  for (const w of [...specialWindows(y - 1), ...specialWindows(y)]) if (k >= w.start && k <= w.end) return w.name;
  return null;
}

/* ───────── Weekend blocks ───────── */
function weekendBlocks(startYm, count) {
  const yms = rangeYms(startYm, count);
  const out = [];
  yms.forEach(ym => monthKeys(ym).forEach(k => {
    if (dowOfKey(k) !== 6) return;
    const days = [keyPlus(k, -1), k, keyPlus(k, 1)];
    const sat = fromKey(k);
    const nth = Math.ceil(sat.getDate() / 7);
    out.push({ satKey: k, ym, days, nth, isFirstSat: nth === 1, isSecondSat: nth === 2,
      specialAuto: days.map(specialNameOf).find(Boolean) || null });
  }));
  return out;
}

/* ───────── Month data accessors ───────── */
const getCode = (months, k, sid) => months[ymOfKey(k)]?.cells?.[sid]?.[String(dayOfKey(k))] || '';
const isLocked = (months, k, sid) => {
  const c = getCode(months, k, sid);
  return !!c && months[ymOfKey(k)]?.locked?.[sid]?.[String(dayOfKey(k))] === c;
};
const slotTone = (months, keys, code, sid) => !sid ? '' : (keys.some(k => getCode(months, k, sid) === code && isLocked(months, k, sid)) ? 'slot-locked' : 'slot-draft');
const isNg    = (months, k, sid) => !!months[ymOfKey(k)]?.ng?.[sid]?.[String(dayOfKey(k))];
const isWish  = (months, k, sid) => !!months[ymOfKey(k)]?.wish?.[sid]?.[String(dayOfKey(k))];   // 当番希望日
const teamOf  = (months, ym, sid) => months[ym]?.teams?.[sid] || '';
const isLeader = (months, ym, sid) => !!months[ym]?.leaders?.[sid];
const tochokuBefore = (months, k, sid) => getCode(months, keyPlus(k, -1), sid) === 'tochoku';   // 前日が当直
const holdersOf = (months, k, code, staff) => staff.filter(s => getCode(months, k, s.id) === code).map(s => s.id);
const isBlockSpecial = (months, b) => {
  const ov = months[b.ym]?.special?.[b.satKey];
  return ov === undefined ? !!b.specialAuto : !!ov;
};
function blockOfDay(k) {
  const w = dowOfKey(k);
  if (w !== 5 && w !== 6 && w !== 0) return null;
  const sat = w === 6 ? k : w === 5 ? keyPlus(k, 1) : keyPlus(k, -1);
  const days = [keyPlus(sat, -1), sat, keyPlus(sat, 1)];
  return { satKey: sat, ym: ymOfKey(sat), days, specialAuto: days.map(specialNameOf).find(Boolean) || null };
}
/* 祝日・連休・年末年始は週末②を複数人にできる。通常の週末は1人 */
function allowsMultiW2(months, k) {
  if (specialNameOf(k)) return true;
  const b = blockOfDay(k);
  return !!(b && isBlockSpecial(months, b));
}
/* 祝日②は、入れた日が平日の祝日でも土日・年末年始でも複数人にできる */
function allowsMultiH2() { return true; }

const wantsUrakami = (s) => !!s && s.urakami !== false;     // 未設定は希望ありとして扱う
const isExtOnly = (s) => !!s?.extOnly;                      // 外勤のみ（週末当番・オンコール・祝日当番には入らない）
const ONCALL_CODES = ['toban', 'w1', 'w2', 'h1', 'h2'];
const forOncall = (people, currentId) => people.filter(s => !isExtOnly(s) || s.id === currentId);
const isEnrolledIn = (s, ym) => {
  if (!s || s.status !== 'active' || s.noDuty) return false;
  if (s.startYm && ym < s.startYm) return false;
  if (s.endYm && ym > s.endYm) return false;
  return true;
};
/* 勤務移動・出産など。開始月だけ入れて終了が空なら、戻すまで外れる */
const isOnLeave = (s, ym) => {
  if (!isEnrolledIn(s, ym) || !s.leaveStartYm) return false;
  if (ym < s.leaveStartYm) return false;
  if (s.leaveEndYm && ym > s.leaveEndYm) return false;
  return true;
};
const isStaffActiveIn = (s, ym) => isEnrolledIn(s, ym) && !isOnLeave(s, ym);
const activeIn = (staff, ym) => staff.filter(s => isStaffActiveIn(s, ym));
const listedIn = (staff, ym) => {
  const on = [], off = [];
  staff.forEach(s => { if (!isEnrolledIn(s, ym)) return; (isOnLeave(s, ym) ? off : on).push(s); });
  return on.concat(off);
};
const leaveLabel = (s) => s?.leaveStartYm ? `シフト外 ${s.leaveStartYm}〜${s.leaveEndYm || ''}` : '';

/* 人 sid が日 k に「その枠に入れる」か（枠 code 以外が入っていたら不可） */
const cellFreeFor = (months, k, sid, code) => {
  const c = getCode(months, k, sid);
  return (!c || c === code) && !isNg(months, k, sid);
};
/* 外来期間の中か（前後の日が外来） */
const gairaiAround = (months, k, sid, r = 1) => {
  for (let i = -r; i <= r; i++) if (getCode(months, keyPlus(k, i), sid) === 'gairai') return true;
  return false;
};
const GAIRAI_DUTY = ['toban', 'w1', 'w2', 'h1', 'h2'];
const dayGap = (a, b) => Math.round((fromKey(b) - fromKey(a)) / 86400000);
/* 外来の連続期間。月曜だけ空いている2週は1つの期間とみなす。当番で上書きされた日と、前後が外来の空白の週末も含める */
function gairaiPeriods(months, sid) {
  const yms = Object.keys(months || {}).sort();
  if (!yms.length) return [];
  const from = `${yms[0]}-01`, to = monthKeys(yms[yms.length - 1]).slice(-1)[0];
  const marks = new Set();
  const cover = (k) => {
    const c = getCode(months, k, sid);
    return !c || c === 'gairai' || GAIRAI_DUTY.includes(c) || c === 'nakazawa' || c === 'urakami' || c === 'kinen';
  };
  for (let k = from; k <= to; k = keyPlus(k, 1)) if (getCode(months, k, sid) === 'gairai') marks.add(k);
  for (let sat = from; sat <= to; sat = keyPlus(sat, 1)) {
    if (dowOfKey(sat) !== 6) continue;
    const days = [keyPlus(sat, -1), sat, keyPlus(sat, 1)];
    const duty = days.some(d => GAIRAI_DUTY.includes(getCode(months, d, sid)));
    const blank = days.every(d => (d < from || d > to) || !getCode(months, d, sid));
    const left = marks.has(keyPlus(days[0], -1)) || getCode(months, keyPlus(days[0], -1), sid) === 'gairai';
    const right = marks.has(keyPlus(days[2], 1)) || getCode(months, keyPlus(days[2], 1), sid) === 'gairai';
    const touch = days.some(d => getCode(months, d, sid) === 'gairai') || left || right;
    if ((duty && touch) || (blank && left && right && days.every(d => d < from || d > to || cover(d))))
      days.forEach(d => { if (d >= from && d <= to) marks.add(d); });
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (let k = from; k <= to; k = keyPlus(k, 1)) {
      if (marks.has(k)) continue;
      const c = getCode(months, k, sid);
      if (!(GAIRAI_DUTY.includes(c) || c === 'nakazawa' || c === 'urakami' || c === 'kinen')) continue;
      if (marks.has(keyPlus(k, -1)) || marks.has(keyPlus(k, 1))) { marks.add(k); grew = true; }
    }
  }
  const periods = [];
  [...marks].sort().forEach(k => {
    const last = periods[periods.length - 1];
    if (last && dayGap(last.end, k) <= 2) { if (k > last.end) last.end = k; }
    else periods.push({ start: k, end: k });
  });
  return periods;
}
/* 外来の中日は、他に入れないときだけ可。直前の週末と、期間の最後の週末は可。どちらも注意を出す */
const gairaiWeekendBetween = (months, b, sid) => gairaiPeriods(months, sid).some(p => p.start < b.days[0] && p.end > b.days[2]);
const gairaiWeekendEdge = (months, b, sid) => {
  if (gairaiWeekendBetween(months, b, sid)) return false;
  const sun = b.days[2];
  return gairaiPeriods(months, sid).some(p => {
    const overlaps = b.days.some(k => k >= p.start && k <= p.end);
    const justBefore = p.start > sun && p.start <= keyPlus(sun, 4);
    return overlaps || justBefore;
  });
};
/* 同じチームで、どちらかが外来の前後の週末なら入れない。別チーム同士の前後は可 */
const sameTeamGairaiEdge = (months, b, a, c) => {
  const ta = teamOf(months, b.ym, a), tc = teamOf(months, b.ym, c);
  return !!(a && c && ta && ta === tc && (gairaiWeekendEdge(months, b, a) || gairaiWeekendEdge(months, b, c)));
};
const gairaiDayKind = (months, k, sid) => {
  const periods = gairaiPeriods(months, sid);
  if (periods.some(p => p.start < k && p.end > k)) return '中日';
  if (periods.some(p => (k >= p.start && k <= p.end) || (p.start > k && p.start <= keyPlus(k, 4)) || (p.end < k && p.end >= keyPlus(k, -4)))) return '前後';
  return gairaiAround(months, k, sid, 1) ? '前後' : '';
};
const holidayDutyDayOk = (k) => isHolidayKey(k) || !!specialNameOf(k);
const shownIssues = (list) => {
  const errs = list.filter(i => i.level === 'error');
  const picked = errs.length ? errs : list.filter(i => i.level === 'warn');
  const seen = new Set();
  return picked.filter(i => { const key = i.msg.replace(/^[^ ]+ /, ''); if (seen.has(key)) return false; seen.add(key); return true; });
};
const weekendCellFree = (months, k, sid, code) => {
  const c = getCode(months, k, sid);
  return (!c || c === code || c === 'gairai') && !isNg(months, k, sid);
};
const restoredDutyCode = (months, k, sid) => gairaiPeriods(months, sid).some(p => k >= p.start && k <= p.end) ? 'gairai' : null;
const fairnessYearIds = (staff, fy) => new Set(staff.filter(s => s.status === 'active' && !s.noDuty && !isExtOnly(s) && fiscalMonths(fy).every(m => isStaffActiveIn(s, m))).map(s => s.id));
/* 祝日当番（GW・SW・年末年始は除く）か浦上が、この週末の前の週か次の週にある */
const nearHolidayOrUrakami = (months, b, sid) => {
  const from = keyPlus(b.days[0], -7), to = keyPlus(b.days[2], 7);
  for (let k = from; k <= to; k = keyPlus(k, 1)) {
    if (k >= b.days[0] && k <= b.days[2]) continue;
    const c = getCode(months, k, sid);
    if (c === 'urakami') return true;
    if ((c === 'h1' || c === 'h2') && !specialNameOf(k)) return true;
  }
  return false;
};
function healGairaiEntries(months, staff, keys) {
  const local = JSON.parse(JSON.stringify(months));
  const entries = [];
  keys.forEach(k => staff.forEach(s => {
    if (getCode(months, k, s.id)) return;
    if (restoredDutyCode(months, k, s.id) !== 'gairai') return;
    const ym = ymOfKey(k), d = String(dayOfKey(k));
    if (!local[ym]) local[ym] = {}; if (!local[ym].cells) local[ym].cells = {}; if (!local[ym].cells[s.id]) local[ym].cells[s.id] = {};
    local[ym].cells[s.id][d] = 'gairai';
    entries.push({ ym, sid: s.id, d: Number(d), code: 'gairai' });
  }));
  return { local, entries };
}

/* ───────── Counts (年度: 4月〜3月) ───────── */
function countsFor(months, staff, fy) {
  const out = Object.fromEntries(staff.map(s => [s.id, { w: 0, w1: 0, w2: 0, w1ss: 0, w2ss: 0, toban: 0, h: 0, h1: 0, h2: 0, nakazawa: 0, urakami: 0, kinen: 0, tochoku: 0 }]));
  fiscalMonths(fy).forEach(ym => {
    const cells = months[ym]?.cells || {};
    Object.entries(cells).forEach(([sid, days]) => {
      if (!out[sid]) return;
      Object.entries(days).forEach(([d, c]) => {
        const k = `${ym}-${pad2(Number(d))}`;
        if (c === 'w1' || c === 'w2') {
          const dow = dowOfKey(k);
          if (dow === 6) { out[sid].w++; out[sid][c]++; }   // 自動下書きの公平性は土曜で1ブロック
          if (dow === 6 || dow === 0) out[sid][c + 'ss']++;   // 集計の表示は土日で2回
        }
        else if (c === 'toban') out[sid].toban++;
        else if (c === 'h1' || c === 'h2') { out[sid].h++; out[sid][c]++; }
        else if (c === 'nakazawa') out[sid].nakazawa++;
        else if (c === 'urakami' && dowOfKey(k) === 6) out[sid].urakami++;
        else if (c === 'kinen') out[sid].kinen++;
        else if (c === 'tochoku') out[sid].tochoku++;
      });
    });
  });
  return out;
}

/* ───────── Validation ───────── */
function validate(months, staff, yms) {
  const issues = [];   // { level: 'error'|'warn'|'info', key, sid?, msg }
  const byId = Object.fromEntries(staff.map(s => [s.id, s]));
  const nameOf = (sid) => byId[sid]?.name || sid;
  const add = (level, key, sid, msg) => issues.push({ level, key, sid, msg });
  const startYm = yms[0];
  const blocks = weekendBlocks(startYm, yms.length);

  // --- weekend blocks ---
  let prevPair = null;
  const prevBlock = weekendBlocks(addMonths(startYm, -1), 1).pop();
  if (prevBlock) prevPair = new Set([...holdersOf(months, prevBlock.satKey, 'w1', staff), ...holdersOf(months, prevBlock.satKey, 'w2', staff)]);
  blocks.forEach(b => {
    const special = isBlockSpecial(months, b);
    const w1 = holdersOf(months, b.satKey, 'w1', staff);
    const w2 = holdersOf(months, b.satKey, 'w2', staff);
    if (w1.length > 1) add('error', b.satKey, null, `${fmtMd(b.satKey)} 週末①が複数人に入っています`);
    if (w2.length > 1 && !special) add('error', b.satKey, null, `${fmtMd(b.satKey)} 週末②が複数人に入っています`);
    if (!special) {
      if (!w1.length) add('info', b.satKey, null, `${fmtMd(b.satKey)} 週末① 未割当`);
      if (!w2.length) add('info', b.satKey, null, `${fmtMd(b.satKey)} 週末② 未割当`);
    }
    const a = w1[0];
    w2.forEach(c => { if (a && a === c) add('error', b.satKey, a, `${fmtMd(b.satKey)} ${nameOf(a)} が週末①②の両方に入っています`); });
    const midori = MIDORI === 'w1' ? a : w2[0];
    if (midori && !byId[midori]?.omura) add('error', b.satKey, midori, `${fmtMd(b.satKey)} ${nameOf(midori)} はみどりグループ希望ではありません（${codeLabel(MIDORI)}はみどり兼任・大村市在住者）`);
    w2.forEach(c => {
      if (a && teamOf(months, b.ym, a) && teamOf(months, b.ym, a) === teamOf(months, b.ym, c)) {
        if (sameTeamGairaiEdge(months, b, a, c))
          add('error', b.satKey, c, `${fmtMd(b.satKey)} ${nameOf(a)} と ${nameOf(c)} は同じチームで、外来の前後の週末です`);
        else
          add('error', b.satKey, c, `${fmtMd(b.satKey)} ${nameOf(a)} と ${nameOf(c)} が同じチーム（${teamOf(months, b.ym, a)}）です`);
      }
    });
    [['w1', w1], ['w2', w2]].forEach(([slot, ids]) => ids.forEach(sid => {
      if (!isStaffActiveIn(byId[sid], b.ym)) add('error', b.satKey, sid, `${fmtMd(b.satKey)} ${nameOf(sid)} は${isOnLeave(byId[sid], b.ym) ? 'シフト外の期間' : '在籍期間外'}です`);
      if (isExtOnly(byId[sid])) add('error', b.satKey, sid, `${fmtMd(b.satKey)} ${nameOf(sid)} は外勤のみです（週末当番の対象外）`);
      if (!special) b.days.forEach(k => {
        const code = getCode(months, k, sid);
        if (code !== slot) add('warn', k, sid, `${fmtMd(k)} ${nameOf(sid)} の${codeLabel(slot)}が3日そろっていません（${code ? codeLabel(code) : '空欄'}）`);
        if (isNg(months, k, sid)) add('error', k, sid, `${fmtMd(k)} ${nameOf(sid)} の不可日（✖）に${codeLabel(slot)}が入っています`);
      });
      if (gairaiWeekendBetween(months, b, sid))
        add('warn', b.satKey, sid, `${fmtMd(b.satKey)} ${nameOf(sid)} は外来の中日の週末です`);
      else if (gairaiWeekendEdge(months, b, sid)) {
        const blocked = (sid === a && w2.some(c => sameTeamGairaiEdge(months, b, a, c)))
          || (a && w2.includes(sid) && sameTeamGairaiEdge(months, b, a, sid));
        if (!blocked) add('warn', b.satKey, sid, `${fmtMd(b.satKey)} ${nameOf(sid)} は外来の前後の週末です`);
      }
      if (tochokuBefore(months, b.days[0], sid)) add('error', b.satKey, sid, `${fmtMd(b.satKey)} ${nameOf(sid)} は木曜当直（金曜の申し送りがあるため週末当番不可）`);
      if (prevPair && prevPair.has(sid)) add('warn', b.satKey, sid, `${fmtMd(b.satKey)} ${nameOf(sid)} は2週連続の週末当番です`);
    }));
    // 記念 (第1土曜)
    const kin = holdersOf(months, b.satKey, 'kinen', staff);
    kin.forEach(sid => {
      if (w1.includes(sid) || w2.includes(sid)) add('error', b.satKey, sid, `${fmtMd(b.satKey)} ${nameOf(sid)} が記念と週末当番の両方に入っています`);
      if (!byId[sid]?.ueda) add('warn', b.satKey, sid, `${fmtMd(b.satKey)} ${nameOf(sid)} は上田記念の希望者ではありません`);
      if (!b.isFirstSat) add('warn', b.satKey, sid, `${fmtMd(b.satKey)} 記念は第1土曜のみです`);
    });
    if (b.isFirstSat && !kin.length && staff.some(s => s.ueda && isStaffActiveIn(s, b.ym))) add('info', b.satKey, null, `${fmtMd(b.satKey)} 記念（第1土曜）未割当`);
    // 浦上 (第2土日)
    const ur = holdersOf(months, b.satKey, 'urakami', staff);
    const urSun = holdersOf(months, b.days[2], 'urakami', staff);
    if (b.isSecondSat) {
      if (!ur.length) add('info', b.satKey, null, `${fmtMd(b.satKey)} 浦上（第2土日）未割当`);
      ur.forEach(sid => {
        if (!urSun.includes(sid)) add('warn', b.satKey, sid, `${fmtMd(b.satKey)} ${nameOf(sid)} の浦上が日曜に入っていません`);
        if (isNg(months, b.satKey, sid) || isNg(months, b.days[2], sid)) add('error', b.satKey, sid, `${fmtMd(b.satKey)} ${nameOf(sid)} の不可日（✖）に浦上が入っています`);
        if (!wantsUrakami(byId[sid])) add('warn', b.satKey, sid, `${fmtMd(b.satKey)} ${nameOf(sid)} は浦上病院の希望者ではありません`);
      });
    } else {
      ur.forEach(sid => add('warn', b.satKey, sid, `${fmtMd(b.satKey)} 浦上は第2土日のみです`));
    }
    prevPair = new Set([...w1, ...w2]);
  });

  // --- per-day checks ---
  yms.forEach(ym => monthKeys(ym).forEach(k => {
    const dow = dowOfKey(k);
    const special = specialNameOf(k);
    const tb = holdersOf(months, k, 'toban', staff);
    if (isTobanDay(k) && !tb.length && !(isSpecialWeekday(k) && (holdersOf(months, k, 'w1', staff).length || holdersOf(months, k, 'w2', staff).length)))
      add('info', k, null, `${fmtMd(k)} 当番 未割当${isSpecialWeekday(k) ? `（別枠: ${specialNameOf(k)}・祝日・連休画面で個別設定）` : ''}`);
    if (tb.length > 1) add('error', k, null, `${fmtMd(k)} 当番が複数人に入っています`);
    tb.forEach(sid => {
      if (!isTobanDay(k)) add('warn', k, sid, `${fmtMd(k)} 平日当番は月〜木のみです（${nameOf(sid)}）`);
      if (gairaiAround(months, k, sid, 1)) add('error', k, sid, `${fmtMd(k)} ${nameOf(sid)} は外来期間中です（当番不可）`);
      if (tochokuBefore(months, k, sid)) add('error', k, sid, `${fmtMd(k)} ${nameOf(sid)} は前日当直（翌日は当番なし）`);
      if (isLeader(months, ym, sid)) add('warn', k, sid, `${fmtMd(k)} ${nameOf(sid)} はスタッフ枠リーダー（平日当番は免除）`);
      if (isNg(months, k, sid)) add('error', k, sid, `${fmtMd(k)} ${nameOf(sid)} の不可日（✖）に当番が入っています`);
      if (!isStaffActiveIn(byId[sid], ym)) add('error', k, sid, `${fmtMd(k)} ${nameOf(sid)} は${isOnLeave(byId[sid], ym) ? 'シフト外の期間' : '在籍期間外'}です`);
      if (isExtOnly(byId[sid])) add('error', k, sid, `${fmtMd(k)} ${nameOf(sid)} は外勤のみです（平日当番の対象外）`);
    });
    if (dow === 1 && !isHolidayKey(k)) {
      const nz = holdersOf(months, k, 'nakazawa', staff);
      if (!nz.length) add('info', k, null, `${fmtMd(k)} 中澤（月曜）未割当`);
      nz.forEach(sid => { if (!gairaiAround(months, k, sid, 3)) add('warn', k, sid, `${fmtMd(k)} ${nameOf(sid)} は外来チームではないようです（中澤）`); });
    } else {
      holdersOf(months, k, 'nakazawa', staff).forEach(sid => add('warn', k, sid, `${fmtMd(k)} 中澤は毎週月曜（平日）のみです`));
    }
    {
      const h1 = holdersOf(months, k, 'h1', staff), h2 = holdersOf(months, k, 'h2', staff);
      if (isWeekdayHoliday(k)) {
        if (!h1.length) add('info', k, null, `${fmtMd(k)} ${holidayName(k)} 祝日① 未割当${special ? `（別枠: ${special}）` : ''}`);
        if (RULES.holidaySlots >= 2 && !h2.length) add('info', k, null, `${fmtMd(k)} ${holidayName(k)} 祝日② 未割当${special ? `（別枠: ${special}）` : ''}`);
      } else if ((h1.length || h2.length) && !holidayDutyDayOk(k)) {
        [...h1, ...h2].forEach(sid => add('warn', k, sid, `${fmtMd(k)} 祝日当番が祝日以外に入っています（${nameOf(sid)}）`));
      }
      if (h1.length || h2.length || isWeekdayHoliday(k)) {
        if (h1.length > 1) add('error', k, null, `${fmtMd(k)} 祝日①が複数人に入っています`);
        h2.forEach(sid => { if (h1.includes(sid)) add('error', k, sid, `${fmtMd(k)} ${nameOf(sid)} が祝日①②の両方に入っています`); });
        const hm = (MIDORI_H === 'h1' ? h1 : h2)[0];
        if (hm && !byId[hm]?.omura) add('error', k, hm, `${fmtMd(k)} ${nameOf(hm)} は大村在住ではありません（祝日${codeLabel(MIDORI_H).slice(-1)}はみどり兼任）`);
        [...h1, ...h2].forEach(sid => {
          if (!isStaffActiveIn(byId[sid], ym)) add('error', k, sid, `${fmtMd(k)} ${nameOf(sid)} は${isOnLeave(byId[sid], ym) ? 'シフト外の期間' : '在籍期間外'}です`);
          if (isExtOnly(byId[sid])) add('error', k, sid, `${fmtMd(k)} ${nameOf(sid)} は外勤のみです（祝日当番の対象外）`);
          if (isNg(months, k, sid)) add('error', k, sid, `${fmtMd(k)} ${nameOf(sid)} の不可日（✖）に祝日当番が入っています`);
          const gKind = gairaiDayKind(months, k, sid);
          if (gKind) add('warn', k, sid, `${fmtMd(k)} ${nameOf(sid)} は外来の${gKind}です`);
        });
      }
    }
    if (isSpecialWeekday(k)) {
      const sw1 = holdersOf(months, k, 'w1', staff), sw2 = holdersOf(months, k, 'w2', staff);
      if (sw1.length > 1) add('error', k, null, `${fmtMd(k)} 週末①が複数人に入っています`);
      sw2.forEach(sid => { if (sw1.includes(sid)) add('error', k, sid, `${fmtMd(k)} ${nameOf(sid)} が週末①②の両方に入っています`); });
      const sm = (MIDORI === 'w1' ? sw1 : sw2)[0];
      if (sm && !byId[sm]?.omura) add('error', k, sm, `${fmtMd(k)} ${nameOf(sm)} はみどりグループ希望ではありません（${codeLabel(MIDORI)}はみどり兼任・大村市在住者）`);
      [...sw1, ...sw2].forEach(sid => {
        if (!isStaffActiveIn(byId[sid], ym)) add('error', k, sid, `${fmtMd(k)} ${nameOf(sid)} は${isOnLeave(byId[sid], ym) ? 'シフト外の期間' : '在籍期間外'}です`);
        if (isExtOnly(byId[sid])) add('error', k, sid, `${fmtMd(k)} ${nameOf(sid)} は外勤のみです（週末当番の対象外）`);
        if (isNg(months, k, sid)) add('error', k, sid, `${fmtMd(k)} ${nameOf(sid)} の不可日（✖）に${codeLabel(getCode(months, k, sid))}が入っています`);
        const gKind = gairaiDayKind(months, k, sid);
        if (gKind) add('warn', k, sid, `${fmtMd(k)} ${nameOf(sid)} は外来の${gKind}です`);
      });
    }
    // ✖ に何か入っている（当番類以外）
    staff.forEach(s => {
      const c = getCode(months, k, s.id);
      if (c && isNg(months, k, s.id) && !['toban', 'w1', 'w2', 'h1', 'h2'].includes(c) && DUTY_CODES.includes(c))
        add('error', k, s.id, `${fmtMd(k)} ${s.name} の不可日（✖）に${codeLabel(c)}が入っています`);
    });
  }));
  return issues;
}

/* ───────── Auto draft ───────── */
const shuffle = (arr) => { const a = [...arr]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

/* 週末当番の下書き（確定枠は残し、空欄と下書きを埋める） */
function draftWeekends(months, staff, startYm, count) {
  const skipped = [];
  const healed = healGairaiEntries(months, staff, rangeYms(startYm, count).flatMap(monthKeys));
  const entries = healed.entries;
  const local = healed.local;            // 仮置き用コピー
  const put = (k, sid, code) => {
    const ym = ymOfKey(k), d = String(dayOfKey(k));
    if (!local[ym]) local[ym] = {}; if (!local[ym].cells) local[ym].cells = {}; if (!local[ym].cells[sid]) local[ym].cells[sid] = {};
    local[ym].cells[sid][d] = code; entries.push({ ym, sid, d: Number(d), code });
  };
  const fy = fiscalYearOf(startYm);
  const rangeCount = Object.fromEntries(staff.map(s => [s.id, 0]));
  const release = (k, sid) => {
    const y = ymOfKey(k), d = String(dayOfKey(k));
    const back = restoredDutyCode(local, k, sid);
    if (!local[y]) local[y] = {}; if (!local[y].cells) local[y].cells = {}; if (!local[y].cells[sid]) local[y].cells[sid] = {};
    if (back) local[y].cells[sid][d] = back; else delete local[y].cells[sid][d];
    entries.push({ ym: y, sid, d: Number(d), code: back });
  };
  const blocks = weekendBlocks(startYm, count);
  blocks.forEach(b => {
    if (isBlockSpecial(local, b)) return;
    ['w1', 'w2'].forEach(slot => {
      const sid = holdersOf(local, b.satKey, slot, staff)[0];
      if (!sid || b.days.some(k => getCode(local, k, sid) === slot && isLocked(local, k, sid))) return;
      b.days.forEach(k => { if (getCode(local, k, sid) === slot) release(k, sid); });
    });
  });
  const counts = countsFor(local, staff, fy);
  const slotCounts = Object.fromEntries(staff.map(s => [s.id, { w1: counts[s.id]?.w1 || 0, w2: counts[s.id]?.w2 || 0 }]));
  const fairIds = fairnessYearIds(staff, fy);
  const sum12 = (sid) => (slotCounts[sid]?.w1 || 0) + (slotCounts[sid]?.w2 || 0);
  const prevBlock = weekendBlocks(addMonths(startYm, -1), 1).pop();
  let prevPair = prevBlock ? new Set([...holdersOf(months, prevBlock.satKey, 'w1', staff), ...holdersOf(months, prevBlock.satKey, 'w2', staff)]) : new Set();

  blocks.forEach(b => {
    if (isBlockSpecial(local, b)) { prevPair = new Set([...holdersOf(local, b.satKey, 'w1', staff), ...holdersOf(local, b.satKey, 'w2', staff)]); return; }
    const cur = { w1: holdersOf(local, b.satKey, 'w1', staff)[0], w2: holdersOf(local, b.satKey, 'w2', staff)[0] };
    const pool = activeIn(staff, b.ym);
    const eligible = (sid, slot) => b.days.every(k => weekendCellFree(local, k, sid, slot)) &&
      !tochokuBefore(local, b.days[0], sid);
    const monthLoad = (sid) => monthKeys(b.ym).filter(k => dowOfKey(k) === 6 && ['w1', 'w2'].includes(getCode(local, k, sid))).length;
    const monthSlotLoad = (sid, slot) => monthKeys(b.ym).filter(k => dowOfKey(k) === 6 && getCode(local, k, sid) === slot).length;
    const score = (sid, slot) => (fairIds.has(sid) ? sum12(sid) : 0) + (slotCounts[sid]?.[slot] || 0) + (counts[sid]?.w || 0) * 0.25 + rangeCount[sid] * 1.0 + (prevPair.has(sid) ? 0.75 : 0) - (b.days.some(k => isWish(local, k, sid)) ? 1.0 : 0);
    const pick = (cands, slot) => shuffle(cands).sort((x, y) => score(x, slot) - score(y, slot))[0];

    const order = MIDORI === 'w1' ? ['w1', 'w2'] : ['w2', 'w1'];
    order.forEach(slot => {
      if (cur[slot]) return;
      let cands = pool.filter(s => !isExtOnly(s) && eligible(s.id, slot)).map(s => s.id);
      if (slot === MIDORI) cands = cands.filter(sid => staff.find(s => s.id === sid)?.omura);
      const other = cur[slot === 'w1' ? 'w2' : 'w1'];
      if (other) cands = cands.filter(sid => sid !== other);
      const rested = cands.filter(sid => !prevPair.has(sid));
      if (rested.length) cands = rested;   // ① 2週連続を先に避ける。避けられる人がいるときだけ外す
      const awayFromMiddle = cands.filter(sid => !gairaiWeekendBetween(local, b, sid));
      if (awayFromMiddle.length) cands = awayFromMiddle;   // ② 連続を避けたうえで、外来の中日は他に入れる人がいれば外す。前後は可
      if (!other) {
        const otherSlot = slot === 'w1' ? 'w2' : 'w1';
        const partners = pool.filter(s => !isExtOnly(s) && eligible(s.id, otherSlot) && (otherSlot !== MIDORI || s.omura)).map(s => s.id);
        const pairable = cands.filter(sid => partners.some(pid => pid !== sid && !sameTeamGairaiEdge(local, b, sid, pid)));
        if (pairable.length) cands = pairable;   // 相手が同じチームかつ外来前後にしかならない人は、先に外す
      }
      if (other) {
        const open = cands.filter(sid => !sameTeamGairaiEdge(local, b, other, sid));
        if (open.length) cands = open;
        else {
          const relaxed = pool.filter(s => !isExtOnly(s) && eligible(s.id, slot)).map(s => s.id)
            .filter(sid => sid !== other && !sameTeamGairaiEdge(local, b, other, sid));
          const relaxedMidori = slot === MIDORI ? relaxed.filter(sid => staff.find(s => s.id === sid)?.omura) : relaxed;
          if (relaxedMidori.length) cands = relaxedMidori;   // 同じチームかつ外来前後は入れない。連続や中日よりこちらを優先して外す
          else { skipped.push(`${fmtMd(b.satKey)} ${codeLabel(slot)}：同じチームで外来前後になるため候補なし`); return; }
        }
        const ot = teamOf(local, b.ym, other);
        if (ot) {
          const diff = cands.filter(sid => teamOf(local, b.ym, sid) !== ot);
          if (diff.length) cands = diff;   // ③ その中で別チーム。外来前後でなければ、いなければ同チームでも入れる
        }
      }
      const clearNear = cands.filter(sid => !nearHolidayOrUrakami(local, b, sid));
      if (clearNear.length) cands = clearNear;   // ④ 祝日当番・浦上の前後の週はなるべく外す。外せる人がいるときだけ
      if (cands.length) {
        const fairPool = cands.filter(sid => fairIds.has(sid));
        if (fairPool.length) {
          const minSlot = Math.min(...fairPool.map(sid => slotCounts[sid]?.[slot] || 0));
          cands = cands.filter(sid => !fairIds.has(sid) || (slotCounts[sid]?.[slot] || 0) === minSlot);   // ⑤ 週末①または週末②が少ない人。祝日は含めない
        }
      }
      if (cands.length) {
        const fairPool = cands.filter(sid => fairIds.has(sid));
        if (fairPool.length) {
          const minSum = Math.min(...fairPool.map(sum12));
          cands = cands.filter(sid => !fairIds.has(sid) || sum12(sid) === minSum);   // ⑥ 週末①＋週末②が少ない人。祝日は含めない
        }
      }
      if (cands.length) {
        const min = Math.min(...cands.map(monthLoad));
        cands = cands.filter(sid => monthLoad(sid) === min);   // ⑦ 同じ月の回数が少ない人
      }
      if (cands.length) {
        const minSlotMonth = Math.min(...cands.map(sid => monthSlotLoad(sid, slot)));
        cands = cands.filter(sid => monthSlotLoad(sid, slot) === minSlotMonth);   // ⑧ 同じ月の①または②が少ない人
      }
      const chosen = pick(cands, slot);
      if (!chosen) { skipped.push(`${fmtMd(b.satKey)} ${codeLabel(slot)}：候補なし`); return; }
      b.days.forEach(k => put(k, chosen, slot));
      cur[slot] = chosen; rangeCount[chosen]++;
      if (slotCounts[chosen]) slotCounts[chosen][slot]++;
    });
    prevPair = new Set([cur.w1, cur.w2].filter(Boolean));
  });
  return { entries, skipped };
}

/* 平日当番・中澤・浦上・記念の下書き（1か月。確定枠は残し、空欄と下書きを埋める） */
function draftMonth(months, staff, ym) {
  const skipped = [];
  const healed = healGairaiEntries(months, staff, monthKeys(ym));
  const entries = healed.entries;
  const local = healed.local;
  const put = (k, sid, code) => {
    const y = ymOfKey(k), d = String(dayOfKey(k));
    if (!local[y]) local[y] = {}; if (!local[y].cells) local[y].cells = {}; if (!local[y].cells[sid]) local[y].cells[sid] = {};
    local[y].cells[sid][d] = code; entries.push({ ym: y, sid, d: Number(d), code });
  };
  const mc = Object.fromEntries(staff.map(s => [s.id, { toban: 0, nakazawa: 0, kinen: 0, urakami: 0 }]));
  const pool = activeIn(staff, ym);
  const release = (k, sid) => {
    const y = ymOfKey(k), d = String(dayOfKey(k));
    const back = restoredDutyCode(local, k, sid);
    if (!local[y]) local[y] = {}; if (!local[y].cells) local[y].cells = {}; if (!local[y].cells[sid]) local[y].cells[sid] = {};
    if (back) local[y].cells[sid][d] = back; else delete local[y].cells[sid][d];
    entries.push({ ym: y, sid, d: Number(d), code: back });
  };
  const kept = (k, code, sid) => getCode(local, k, sid) === code && isLocked(local, k, sid);
  monthKeys(ym).forEach(k => {
    const dow = dowOfKey(k);
    if (isTobanDay(k) && !isSpecialWeekday(k)) holdersOf(local, k, 'toban', staff).forEach(sid => { if (!kept(k, 'toban', sid)) release(k, sid); });
    if (dow === 1 && !isHolidayKey(k)) holdersOf(local, k, 'nakazawa', staff).forEach(sid => { if (!kept(k, 'nakazawa', sid)) release(k, sid); });
    if (dow === 6 && Math.ceil(dayOfKey(k) / 7) === 2) {
      const sun = keyPlus(k, 1);
      holdersOf(local, k, 'urakami', staff).forEach(sid => {
        if (kept(k, 'urakami', sid) || kept(sun, 'urakami', sid)) return;
        if (getCode(local, k, sid) === 'urakami') release(k, sid);
        if (getCode(local, sun, sid) === 'urakami') release(sun, sid);
      });
    }
    if (dow === 6 && Math.ceil(dayOfKey(k) / 7) === 1) holdersOf(local, k, 'kinen', staff).forEach(sid => { if (!kept(k, 'kinen', sid)) release(k, sid); });
  });
  const counts = countsFor(local, staff, fiscalYearOf(ym));
  const pick = (cands, key, k) => { const sc = (sid) => (counts[sid]?.[key] || 0) + mc[sid][key] * 1.5 - (k && isWish(local, k, sid) ? 1.0 : 0); return shuffle(cands).sort((x, y) => sc(x) - sc(y))[0]; };
  const dutyOn = (k, sid) => ['toban', 'w1', 'w2', 'h1', 'h2'].includes(getCode(local, k, sid));
  const mondayOf = (k) => { const dow = dowOfKey(k); return keyPlus(k, dow === 0 ? -6 : 1 - dow); };
  const tobanThisWeek = (k, sid) => {
    let n = 0;
    for (let d = mondayOf(k); d < k; d = keyPlus(d, 1)) if (getCode(local, d, sid) === 'toban') n++;
    return n;
  };

  monthKeys(ym).forEach(k => {
    const dow = dowOfKey(k);
    // 平日当番（月〜木）。前日が当番・週末当番・祝日当番の人は外し、同じ週にまだ入っていない人を優先する
    if (isTobanDay(k) && !isSpecialWeekday(k) && !holdersOf(local, k, 'toban', staff).length) {
      let cands = pool.filter(s => !isExtOnly(s) && cellFreeFor(local, k, s.id, 'toban') && !gairaiAround(local, k, s.id, 1)
        && !tochokuBefore(local, k, s.id) && !isLeader(local, ym, s.id)).map(s => s.id);
      const rested = cands.filter(sid => !dutyOn(keyPlus(k, -1), sid));
      if (rested.length) cands = rested;
      const once = cands.filter(sid => tobanThisWeek(k, sid) === 0);
      if (once.length) cands = once;
      const c = pick(cands, 'toban', k);
      if (c) { put(k, c, 'toban'); mc[c].toban++; } else skipped.push(`${fmtMd(k)} 当番：候補なし`);
    }
    // 中澤（月曜・外来チーム）
    if (dow === 1 && !isHolidayKey(k) && !holdersOf(local, k, 'nakazawa', staff).length) {
      const cands = pool.filter(s => getCode(local, k, s.id) === 'gairai' && !isNg(local, k, s.id)).map(s => s.id);
      const c = pick(cands, 'nakazawa');
      if (c) { put(k, c, 'nakazawa'); mc[c].nakazawa++; } else skipped.push(`${fmtMd(k)} 中澤：外来チームに候補なし`);
    }
    // 浦上（第2土日・全員で年間均等。土日とも空いていて✖でない人から、年度回数の少ない順）
    if (dow === 6 && Math.ceil(dayOfKey(k) / 7) === 2 && !holdersOf(local, k, 'urakami', staff).length) {
      const sun = keyPlus(k, 1);
      const okCode = (c) => ['', 'gairai', 'urakami'].includes(c);
      const cands = pool.filter(s => wantsUrakami(s) && okCode(getCode(local, k, s.id)) && okCode(getCode(local, sun, s.id))
        && !isNg(local, k, s.id) && !isNg(local, sun, s.id)).map(s => s.id);
      const c = pick(cands, 'urakami', k);
      if (c) { put(k, c, 'urakami'); put(sun, c, 'urakami'); mc[c].urakami++; } else skipped.push(`${fmtMd(k)} 浦上：候補なし（全員が✖か予定あり）`);
    }
    // 記念（第1土曜・希望者・週末当番と重複不可）
    if (dow === 6 && Math.ceil(dayOfKey(k) / 7) === 1 && !holdersOf(local, k, 'kinen', staff).length) {
      const cands = pool.filter(s => s.ueda && ['', 'gairai'].includes(getCode(local, k, s.id)) && !isNg(local, k, s.id)).map(s => s.id);
      const c = pick(cands, 'kinen');
      if (c) { put(k, c, 'kinen'); mc[c].kinen++; } else if (pool.some(s => s.ueda)) skipped.push(`${fmtMd(k)} 記念：候補なし`);
    }
  });
  return { entries, skipped };
}

/* ===================== UI ===================== */

/* ───────── Colors (avatar) ───────── */
const AV = ['#0E6F69', '#1D3F8C', '#8A3D00', '#4B2E83', '#7A2A5A', '#3E5A24', '#6B4A00', '#343A46', '#B3261E', '#0A5A51', '#566F89', '#965488'];
const avColor = (s) => AV[((s?.colorIndex ?? 0) % AV.length + AV.length) % AV.length];
const shortName = (n) => (n || '').replace(/\s+/g, ' ').trim();

/* ───────── Firestore writes ───────── */
async function writeEntries(entries) {
  if (!entries.length) return;
  const byYm = {};
  entries.forEach(e => {
    if (!byYm[e.ym]) byYm[e.ym] = {};
    if (!byYm[e.ym][e.sid]) byYm[e.ym][e.sid] = {};
    byYm[e.ym][e.sid][String(e.d)] = e.code ? e.code : FV.delete();
  });
  const yms = Object.keys(byYm);
  for (let i = 0; i < yms.length; i += 400) {
    const batch = db.batch();
    yms.slice(i, i + 400).forEach(ym => batch.set(monthsCol().doc(ym), { ym, cells: byYm[ym], updatedAt: Date.now() }, { merge: true }));
    await batch.commit();
  }
}
const patchMonth = (ym, patch) => monthsCol().doc(ym).set({ ym, ...patch, updatedAt: Date.now() }, { merge: true });
async function unlockEntries(entries) {
  const byYm = {};
  entries.forEach(e => {
    if (!e?.sid) return;
    if (!byYm[e.ym]) byYm[e.ym] = {};
    if (!byYm[e.ym][e.sid]) byYm[e.ym][e.sid] = {};
    byYm[e.ym][e.sid][String(e.d)] = FV.delete();
  });
  for (const ym of Object.keys(byYm)) await patchMonth(ym, { locked: byYm[ym] });
}
async function setSlotLock(keys, sid, code, on) {
  if (!sid || !keys.length) return;
  const byYm = {};
  keys.forEach(k => {
    const ym = ymOfKey(k), d = String(dayOfKey(k));
    if (!byYm[ym]) byYm[ym] = {};
    if (!byYm[ym][sid]) byYm[ym][sid] = {};
    byYm[ym][sid][d] = on ? code : FV.delete();
  });
  for (const ym of Object.keys(byYm)) await patchMonth(ym, { locked: byYm[ym] });
}
async function toggleSlotLock(months, keys, sid, code) {
  if (!sid) return;
  const locked = keys.some(k => getCode(months, k, sid) === code && isLocked(months, k, sid));
  await setSlotLock(keys.filter(k => getCode(months, k, sid) === code), sid, code, !locked);
}

/* 日 k の枠 code を sid に（他の人の同じ枠は外す）。sid が空なら解除のみ */
function entriesAssignDay(months, staff, k, code, sid) {
  const ym = ymOfKey(k), d = dayOfKey(k);
  const out = [];
  holdersOf(months, k, code, staff).forEach(h => { if (h !== sid) out.push({ ym, sid: h, d, code: restoredDutyCode(months, k, h) }); });
  if (sid && getCode(months, k, sid) !== code) out.push({ ym, sid, d, code });
  return out;
}
function entriesAssignBlock(months, staff, block, slot, sid) {
  let out = [];
  block.days.forEach(k => { out = out.concat(entriesAssignDay(months, staff, k, slot, sid)); });
  return out;
}
function entriesAddDay(months, k, code, sid) {
  if (!sid || getCode(months, k, sid) === code) return [];
  return [{ ym: ymOfKey(k), sid, d: dayOfKey(k), code }];
}
function entriesRemoveDay(months, k, sid) {
  return [{ ym: ymOfKey(k), sid, d: dayOfKey(k), code: restoredDutyCode(months, k, sid) }];
}
/* 範囲の当番類（下書き）を消す */
function entriesClearCodes(months, staff, keys, codes, draftsOnly) {
  const out = [];
  keys.forEach(k => staff.forEach(s => {
    const c = getCode(months, k, s.id);
    if (!codes.includes(c)) return;
    if (draftsOnly && isLocked(months, k, s.id)) return;
    out.push({ ym: ymOfKey(k), sid: s.id, d: dayOfKey(k), code: restoredDutyCode(months, k, s.id) });
  }));
  return out;
}

/* ───────── Excel（当番シフト：NMC当番シフト.xlsx と同じ列） ───────── */
function exportTobanSheet(ym, months, staff) {
  const { y, m } = parseYm(ym);
  const keys = monthKeys(ym);
  const nm = (k, code) => holdersOf(months, k, code, staff).map(id => shortName(staff.find(s => s.id === id)?.name)).join('・');
  const tanto = (k) => {
    const dow = dowOfKey(k);
    const hol = [nm(k, 'h1'), nm(k, 'h2')].filter(Boolean).join('/');
    const weekend = [nm(k, 'w1'), nm(k, 'w2')].filter(Boolean).join('/');
    if (isWeekdayHoliday(k)) return hol;
    if (dow === 5 || dow === 6 || dow === 0) return weekend || hol;
    return weekend || hol || nm(k, 'toban');
  };
  const header = ['日付', '曜日', '研修医', '担当'];
  const rows = keys.map(k => [`${m + 1}/${dayOfKey(k)}`, dowJP[dowOfKey(k)], '', tanto(k)]);
  const ws = XLSX.utils.aoa_to_sheet([header, ...rows]);
  ws['!cols'] = [{ wch: 7 }, { wch: 5 }, { wch: 10 }, { wch: 16 }];
  const border = { top: { style: 'thin', color: { rgb: '999999' } }, bottom: { style: 'thin', color: { rgb: '999999' } }, left: { style: 'thin', color: { rgb: '999999' } }, right: { style: 'thin', color: { rgb: '999999' } } };
  const font = { name: 'BIZ UDPGothic', sz: 11 };
  for (let c = 0; c < header.length; c++) {
    const h = ws[XLSX.utils.encode_cell({ r: 0, c })]; if (h) h.s = { font: { ...font, bold: true }, fill: { fgColor: { rgb: 'D9D9D9' } }, border, alignment: { horizontal: 'center' } };
  }
  keys.forEach((k, i) => {
    const dow = dowOfKey(k);
    const fill = (dow === 0 || isHolidayKey(k)) ? 'FF0000' : dow === 6 ? '0070C0' : null;
    for (let c = 0; c < header.length; c++) {
      const addr = XLSX.utils.encode_cell({ r: i + 1, c });
      if (!ws[addr]) ws[addr] = { t: 's', v: '' };
      const paint = fill && c <= 1;
      ws[addr].s = { font: { ...font, color: paint ? { rgb: 'FFFFFF' } : undefined, bold: !!paint }, border, alignment: { horizontal: c <= 1 ? 'center' : 'left' }, ...(paint ? { fill: { fgColor: { rgb: fill } } } : {}) };
    }
  });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, `${y}年${m + 1}月`);
  XLSX.writeFile(wb, `NMC当番シフト_${y}${pad2(m + 1)}.xlsx`);
}

/* ───────── 月間勤務表 PDF（氏名 × 日付、色付き） ───────── */
const PDF_FILL = {
  gairai: ['#E6E6E6', '#222222'],
  toban: ['#E23B3B', '#FFFFFF'],
  w1: ['#14A3A3', '#FFFFFF'],
  w2: ['#7A45B5', '#FFFFFF'],
  h1: ['#0E7C72', '#FFFFFF'],
  h2: ['#3A56A8', '#FFFFFF'],
  nakazawa: ['#8B5A2B', '#FFFFFF'],
  urakami: ['#2E8B57', '#FFFFFF'],
  kinen: ['#E07A2F', '#FFFFFF'],
  tochoku: ['#1A1A1A', '#FFFFFF'],
  ake: ['#D5D5D5', '#333333'],
  yakan: ['#1E3A6E', '#FFFFFF'],
  gsapo: ['#6B4423', '#FFFFFF'],
  junya: ['#6B4423', '#FFFFFF'],
};
function pdfCellLabel(code) {
  const t = codeLabel(code);
  if (t === '夜間初期') return '夜間\n初期';
  if (t.length >= 4) return t.slice(0, 2) + '\n' + t.slice(2);
  return t;
}
function pdfMonthSheet(ym, months, staff) {
  const { y, m } = parseYm(ym);
  const keys = monthKeys(ym);
  const people = listedIn(staff, ym);
  const border = '1px solid #8A8A8A';
  const sheetW = 1446, sheetH = 1010, pad = 12, titleH = 34, headH = 28, nameW = 118;
  const rowH = Math.max(36, Math.floor((sheetH - pad * 2 - titleH - headH * 2) / Math.max(people.length, 1)));
  const namePx = rowH >= 64 ? 16 : rowH >= 48 ? 14 : 12;
  const cellPx = rowH >= 64 ? 14 : rowH >= 48 ? 12 : 11;
  const head = document.createElement('div');
  head.style.cssText = `background:#fff;color:#111;width:${sheetW}px;height:${sheetH}px;padding:${pad}px;box-sizing:border-box;font-family:"BIZ UDPGothic",sans-serif;`;
  const title = document.createElement('div');
  title.textContent = `${y}年${m + 1}月　NMCレジデント勤務表`;
  title.style.cssText = `font-size:22px;font-weight:700;line-height:${titleH}px;height:${titleH}px;margin:0;`;
  head.appendChild(title);
  const table = document.createElement('table');
  table.style.cssText = 'border-collapse:collapse;width:100%;table-layout:fixed;';
  const colg = document.createElement('colgroup');
  const nameCol = document.createElement('col');
  nameCol.style.width = `${nameW}px`;
  colg.appendChild(nameCol);
  keys.forEach(() => colg.appendChild(document.createElement('col')));
  table.appendChild(colg);
  const dayTone = (k) => {
    const dow = dowOfKey(k);
    const hol = dow === 0 || isHolidayKey(k);
    return { hol, sat: dow === 6, color: hol ? '#C62828' : dow === 6 ? '#1565C0' : '#222', bg: hol ? '#FDECEC' : dow === 6 ? '#E8F1FB' : '#fff' };
  };
  const thead = document.createElement('thead');
  [['dow'], ['day']].forEach(([kind]) => {
    const hr = document.createElement('tr');
    const corner = document.createElement('th');
    corner.style.cssText = `border:${border};background:#fff;height:${headH}px;`;
    hr.appendChild(corner);
    keys.forEach(k => {
      const tone = dayTone(k);
      const th = document.createElement('th');
      th.textContent = kind === 'dow' ? dowJP[dowOfKey(k)] : String(dayOfKey(k));
      th.style.cssText = `border:${border};background:${tone.bg};color:${tone.color};font-weight:700;font-size:${kind === 'dow' ? 13 : 15}px;height:${headH}px;padding:0;`;
      hr.appendChild(th);
    });
    thead.appendChild(hr);
  });
  table.appendChild(thead);
  const tbody = document.createElement('tbody');
  people.forEach(s => {
    const tr = document.createElement('tr');
    const name = document.createElement('td');
    name.textContent = shortName(s.name);
    name.style.cssText = `border:${border};background:#fff;font-weight:700;font-size:${namePx}px;text-align:left;padding:0 6px;height:${rowH}px;white-space:nowrap;overflow:hidden;`;
    tr.appendChild(name);
    keys.forEach(k => {
      const td = document.createElement('td');
      const code = getCode(months, k, s.id);
      const fill = code ? PDF_FILL[code] : null;
      const tone = dayTone(k);
      const label = code ? pdfCellLabel(code) : (isNg(months, k, s.id) ? '×' : '');
      const bg = fill ? fill[0] : (tone.hol ? '#FFF8F8' : tone.sat ? '#F7FAFE' : '#fff');
      const oneLine = !label.includes('\n');
      const fontPx = label === '×' ? cellPx + 2 : (oneLine && label.length >= 3 ? Math.max(10, cellPx - 2) : cellPx);
      td.style.cssText = `border:${border};background:${bg};color:${fill ? fill[1] : '#C62828'};text-align:center;vertical-align:middle;font-weight:700;font-size:${fontPx}px;line-height:1.05;padding:0;height:${rowH}px;white-space:${oneLine ? 'nowrap' : 'pre-line'};`;
      td.textContent = label;
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);
  head.appendChild(table);
  return head;
}
async function exportMonthPdf(ym, months, staff) {
  if (typeof window.html2canvas !== 'function' || !window.jspdf?.jsPDF) throw new Error('PDF用の読み込みが終わっていません。少し待って再試行してください');
  const { y, m } = parseYm(ym);
  const { jsPDF } = window.jspdf;
  const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageW = pdf.internal.pageSize.getWidth();
  const pageH = pdf.internal.pageSize.getHeight();
  const margin = 4;
  const head = pdfMonthSheet(ym, months, staff);
  head.style.position = 'fixed';
  head.style.left = '-20000px';
  head.style.top = '0';
  document.body.appendChild(head);
  try {
    const canvas = await window.html2canvas(head, { scale: 2, backgroundColor: '#ffffff' });
    pdf.addImage(canvas.toDataURL('image/jpeg', 0.93), 'JPEG', margin, margin, pageW - margin * 2, pageH - margin * 2);
  } finally {
    head.remove();
  }
  pdf.save(`NMCレジデント勤務表_${y}${pad2(m + 1)}.pdf`);
}

/* ───────── Google Calendar ───────── */
let _gcInited = false, _tokenClient = null, _accessToken = null;
function initGoogleClient() {
  return new Promise((resolve, reject) => {
    if (_gcInited) return resolve();
    if (typeof window.gapi === 'undefined' || typeof window.google === 'undefined')
      return reject(new Error('Google API がまだ読み込まれていません。少し待って再試行してください。'));
    window.gapi.load('client', async () => {
      try {
        await window.gapi.client.init({ discoveryDocs: ['https://www.googleapis.com/discovery/v1/apis/calendar/v3/rest'] });
        _tokenClient = window.google.accounts.oauth2.initTokenClient({
          client_id: CONFIG.google.clientId, scope: 'https://www.googleapis.com/auth/calendar.events', callback: '',
        });
        _gcInited = true; resolve();
      } catch (e) { reject(e); }
    });
  });
}
function requestAccessToken() {
  return new Promise((resolve, reject) => {
    if (!_tokenClient) return reject(new Error('OAuth クライアントが未初期化です'));
    _tokenClient.callback = (resp) => { if (resp.error) return reject(new Error(resp.error)); _accessToken = resp.access_token; resolve(resp.access_token); };
    _tokenClient.requestAccessToken({ prompt: _accessToken ? '' : 'consent' });
  });
}
/* 1日1イベント（その日の当番をまとめる） */
function daySummary(k, months, staff) {
  const nm = (code) => holdersOf(months, k, code, staff).map(id => shortName(staff.find(s => s.id === id)?.name)).join('・');
  const parts = [];
  const tb = nm('toban'); if (tb) parts.push(`当番 ${tb}`);
  const w1 = nm('w1'), w2 = nm('w2');
  if (w1) parts.push(`週末① ${w1}${MIDORI === 'w1' ? '(みどり)' : ''}`);
  if (w2) parts.push(`週末② ${w2}${MIDORI === 'w2' ? '(みどり)' : ''}`);
  const h1 = nm('h1'), h2 = nm('h2');
  if (h1) parts.push(`祝日① ${h1}`); if (h2) parts.push(`祝日② ${h2}`);
  const nz = nm('nakazawa'); if (nz) parts.push(`中澤 ${nz}`);
  const ur = nm('urakami'); if (ur) parts.push(`浦上 ${ur}`);
  const ki = nm('kinen'); if (ki) parts.push(`記念 ${ki}`);
  return parts;
}
async function syncMonthToCalendar(ym, months, staff, onProgress) {
  await initGoogleClient();
  await requestAccessToken();
  window.gapi.client.setToken({ access_token: _accessToken });
  const calId = CONFIG.google.calendarId;
  const { y, m } = parseYm(ym);
  const keys = monthKeys(ym);
  const timeMin = new Date(y, m, 1).toISOString(), timeMax = new Date(y, m + 1, 1).toISOString();
  const existing = {};
  try {
    const res = await window.gapi.client.calendar.events.list({ calendarId: calId, timeMin, timeMax, singleEvents: true, privateExtendedProperty: 'app=resident-roster', maxResults: 250 });
    (res.result.items || []).forEach(ev => { const d = ev.extendedProperties?.private?.date; if (d) existing[d] = ev; });
  } catch (e) { console.warn('events.list failed', e); }
  let created = 0, updated = 0, deleted = 0; const errors = [];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const parts = daySummary(k, months, staff);
    try {
      if (!parts.length) {
        if (existing[k]) { await window.gapi.client.calendar.events.delete({ calendarId: calId, eventId: existing[k].id }); deleted++; }
      } else {
        const ev = {
          summary: `【レジ】${parts.join(' / ')}`,
          description: `${CONFIG.org.name} ${CONFIG.org.dept} 勤務表\n${parts.join('\n')}`,
          start: { date: k }, end: { date: keyPlus(k, 1) },
          extendedProperties: { private: { app: 'resident-roster', date: k, month: ym } },
        };
        if (existing[k]) { await window.gapi.client.calendar.events.update({ calendarId: calId, eventId: existing[k].id, resource: ev }); updated++; }
        else { await window.gapi.client.calendar.events.insert({ calendarId: calId, resource: ev }); created++; }
      }
    } catch (e) { errors.push({ date: k, error: e?.result?.error?.message || e.message }); }
    onProgress && onProgress(i + 1, keys.length);
  }
  return { created, updated, deleted, errors };
}

/* ───────── PIN ───────── */
async function pinHash(sid, pin) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`resident-roster:${sid}:${pin}`));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}
const PIN_RE = /^\d{4,6}$/;

/* ───────── Toast ───────── */
function useToast() {
  const [toasts, setToasts] = useState([]);
  const push = (msg, type = 'info') => {
    const id = Math.random().toString(36).slice(2);
    setToasts(t => [...t, { id, msg, type }]);
    setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), 4500);
  };
  const Host = () => (
    <div className="toasts">{toasts.map(t => <div key={t.id} className={`toast ${t.type}`}>{t.msg}</div>)}</div>
  );
  return { push, Host };
}

/* ───────── Small shared UI ───────── */
function MonthNav({ ym, setYm, label }) {
  return (
    <div className="monthnav">
      <button onClick={() => setYm(addMonths(ym, -1))} aria-label="前の月">‹</button>
      <div className="ym">{label ? label(ym) : fmtYm(ym)}</div>
      <button onClick={() => setYm(addMonths(ym, 1))} aria-label="次の月">›</button>
    </div>
  );
}
function CodeChip({ code, small, faint }) {
  if (!code) return null;
  return <span className={`code c-${code} ${small ? 'small' : ''} ${faint ? 'draft' : ''}`}>{codeLabel(code)}</span>;
}
function Legend() {
  const items = ['toban', 'w1', 'w2', 'h1', 'h2', 'nakazawa', 'urakami', 'kinen', 'gairai', 'tochoku', 'ake', 'yakan', 'gsapo'];
  return (
    <div className="legend">
      <span><span className="ng">✖</span> 入れない日</span>
      <span><span className="wish">◎</span> 当番希望日（無印は ○ 可）</span>
      <span><span className="code c-w1 draft">週末①</span> 薄い色は下書き、<span className="code c-w1">週末①</span> 濃い色は確定</span>
      {items.map(c => <span key={c}><span className={`sw c-${c}`}>{codeLabel(c)}</span>{CODES[c].note}</span>)}
    </div>
  );
}
function IssueList({ issues, max = 40 }) {
  const shown = issues.filter(i => i.level !== 'info');
  const infos = issues.filter(i => i.level === 'info');
  if (!shown.length && !infos.length) return <div className="issues"><div className="issue info">問題は見つかりません</div></div>;
  return (
    <div className="issues">
      {shown.slice(0, max).map((i, n) => <div key={n} className={`issue ${i.level}`}>{i.msg}</div>)}
      {shown.length > max && <div className="issue info">他 {shown.length - max} 件</div>}
      {infos.length > 0 && <div className="issue info">未割当 {infos.length} 件</div>}
    </div>
  );
}
/* 人選択（候補状態を表示） */
function PersonSelect({ value, onChange, people, statusOf, disabled, placeholder = '—', className = '' }) {
  return (
    <select className={`sel ${className}`} value={value || ''} disabled={disabled} onChange={e => onChange(e.target.value || null)}>
      <option value="">{placeholder}</option>
      {people.map(s => { const st = statusOf ? statusOf(s) : ''; return <option key={s.id} value={s.id}>{s.name}{st ? `　${st}` : ''}</option>; })}
    </select>
  );
}
function SlotCell({ months, keys, code, sid, isAdmin, children }) {
  const locked = !!sid && keys.some(k => getCode(months, k, sid) === code && isLocked(months, k, sid));
  return (
    <div className="slot">
      {children(slotTone(months, keys, code, sid))}
      {isAdmin && sid ? <button type="button" className={`btn sm ${locked ? 'lock-on' : 'lock-off'}`} onClick={() => toggleSlotLock(months, keys, sid, code)}>{locked ? '確定済' : '確定'}</button> : null}
    </div>
  );
}
function MultiSecondCell({ months, k, code, holders, people, staff, isAdmin, statusOf, onAdd, onRemove }) {
  const taken = new Set(holders);
  const nameOf = (sid) => staff.find(s => s.id === sid)?.name || sid;
  return (
    <div className="slot-stack">
      {holders.map(sid => (
        <SlotCell key={sid} months={months} keys={[k]} code={code} sid={sid} isAdmin={isAdmin}>
          {tone => (
            <Fragment>
              <span className={`hold ${tone}`}>{nameOf(sid)}</span>
              {isAdmin ? <button type="button" className="btn sm" onClick={() => onRemove(sid)}>外す</button> : null}
            </Fragment>
          )}
        </SlotCell>
      ))}
      {isAdmin
        ? <PersonSelect value="" placeholder={holders.length ? '追加' : '—'} people={people.filter(s => !taken.has(s.id))} statusOf={statusOf} onChange={sid => { if (sid) onAdd(sid); }} />
        : (!holders.length ? <span className="muted">—</span> : null)}
    </div>
  );
}

/* ───────── Grid (勤務表) ───────── */
function GridView({ ym, setYm, months, staff, user, isAdmin, issues, actions, push }) {
  const keys = monthKeys(ym);
  const people = useMemo(() => listedIn(staff, ym), [staff, ym]);
  const md = months[ym] || {};
  const confirmed = !!md.confirmed;
  const [picker, setPicker] = useState(null);           // { sid, k }
  const [rangeMode, setRangeMode] = useState(false);    // 外来の範囲入力
  const [anchor, setAnchor] = useState(null);           // { sid, k }
  const [busy, setBusy] = useState('');
  const todayKey = dateKey(new Date());
  const issueMap = useMemo(() => {
    const mp = {};
    issues.forEach(i => { if (!i.sid) return; const id = `${i.key}|${i.sid}`; if (i.level === 'error') mp[id] = 'error'; else if (i.level === 'warn' && !mp[id]) mp[id] = 'warn'; });
    return mp;
  }, [issues]);
  const errCount = issues.filter(i => i.level === 'error').length;
  const warnCount = issues.filter(i => i.level === 'warn').length;

  const onCell = async (s, k) => {
    if (isAdmin) {
      if (rangeMode) {
        if (!anchor || anchor.sid !== s.id) { setAnchor({ sid: s.id, k }); return; }
        const [a, b] = [anchor.k, k].sort();
        const ks = keys.filter(x => x >= a && x <= b);
        await writeEntries(ks.map(x => ({ ym, sid: s.id, d: dayOfKey(x), code: 'gairai' })));
        setAnchor(null); push(`${s.name}：${fmtMd(a)}〜${fmtMd(b)} を外来にしました`, 'success');
        return;
      }
      setPicker({ sid: s.id, k });
      return;
    }
    if (s.id !== user.id) return;
    if (isPastDeadline(ym, months)) { push(`締切（${fmtMd(deadlineOf(ym, months))}）を過ぎています。変更は管理者に依頼してください`, 'warn'); return; }
    if (confirmed) { push('この月は確定済みです。変更は管理者に連絡してください', 'warn'); return; }
    const c = getCode(months, k, s.id);
    if (c && c !== 'gairai' && !SELF_CODES.includes(c) && c !== 'ake') { push(`${codeLabel(c)} が入っている日は変更できません（管理者に連絡）`, 'warn'); return; }
    setPicker({ sid: s.id, k });
  };

  const run = async (label, fn) => { setBusy(label); try { await fn(); } catch (e) { console.error(e); push(`${label}に失敗: ${e.message}`, 'error'); } setBusy(''); };

  return (
    <div className="page">
      <div className="toolbar">
        <MonthNav ym={ym} setYm={setYm} />
        <span className={`pill ${confirmed ? 'ok' : ''}`}>{confirmed ? '確定' : '作成中'}</span>
        <span className="muted">提出締切 {fmtMd(deadlineOf(ym, months))}</span>
        {isAdmin && (() => { const un = activeIn(staff, ym).filter(s => !md.submitted?.[s.id]); return un.length
          ? <span className="pill warn" title={un.map(s => s.name).join('、')}>未入力 {un.length}名：{un.map(s => s.name).join('・')}</span>
          : <span className="pill ok">全員入力済</span>; })()}
        {errCount > 0 && <span className="pill err">違反 {errCount}</span>}
        {warnCount > 0 && <span className="pill warn" style={{ marginLeft: errCount ? 6 : 0 }}>注意 {warnCount}</span>}
        <div className="grow" />
        {isAdmin && <Fragment>
          <button className={`btn sm ${rangeMode ? 'accent' : ''}`} onClick={() => { setRangeMode(!rangeMode); setAnchor(null); }}>
            {rangeMode ? (anchor ? '終点をクリック' : '外来: 始点をクリック') : '外来を範囲入力'}
          </button>
          {!Object.keys(md.teams || {}).length && <button className="btn sm" onClick={actions.copyTeams}>チームを前月からコピー</button>}
          <button className="btn sm" disabled={!!busy} onClick={() => run('自動下書き', actions.draftMonth)}>空欄と下書きを自動下書き</button>
          <button className="btn sm" onClick={() => exportTobanSheet(ym, months, staff)}>当番シフト Excel</button>
          <button className="btn sm" disabled={!!busy} onClick={() => run('勤務表PDF', () => exportMonthPdf(ym, months, staff))}>勤務表 PDF</button>
          <button className="btn sm" disabled={!!busy} onClick={() => run('カレンダー同期', actions.syncCalendar)}>{busy === 'カレンダー同期' ? '同期中…' : 'カレンダー同期'}</button>
          <button className={`btn sm ${confirmed ? '' : 'primary'}`} onClick={() => actions.setConfirmed(!confirmed)}>{confirmed ? '確定を解除' : 'この月を確定'}</button>
        </Fragment>}
      </div>
      {!isAdmin && <p className="note">自分の行をタップして <span className="ng">✖</span>（入れない日）と、病院から指定された 当直・夜間初期・外サポ を入力してください（当直の翌日は自動で「明け」になります）。外来の日にも✖を付けられます。締切は {fmtMd(deadlineOf(ym, months))} です。</p>}
      {isAdmin && rangeMode && <p className="note">同じ人の行で始点 → 終点の順にクリックすると、その期間が「外来」になります。</p>}

      <div className="gridwrap">
        <table className="grid">
          <thead>
            <tr>
              <th className="namecol">氏名</th>
              {keys.map(k => {
                const dow = dowOfKey(k); const hol = isHolidayKey(k);
                return (
                  <th key={k} className={`${dow === 6 ? 'sat' : ''} ${dow === 0 ? 'sun' : ''} ${hol ? 'hol' : ''} ${k === todayKey ? 'today' : ''}`} title={holidayName(k) || specialNameOf(k) || ''}>
                    <div className="dn">{dayOfKey(k)}</div>
                    <div className="dw">{dowJP[dow]}{hol ? '祝' : ''}</div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {people.map(s => (
              <tr key={s.id} className={s.id === user.id ? 'me' : ''} style={isOnLeave(s, ym) ? { opacity: .55 } : undefined}>
                <td className="namecol">
                  <div className="nm">{s.name}{isOnLeave(s, ym) && <span className="pill warn" style={{ marginLeft: 6 }}>シフト外</span>}{isExtOnly(s) && <span className="pill" style={{ marginLeft: 6 }}>外勤</span>}</div>
                  <div className="tm">
                    {isAdmin
                      ? <Fragment>
                          <select value={teamOf(months, ym, s.id)} onChange={e => actions.setTeam(s.id, e.target.value)} aria-label="チーム">
                            <option value="">チーム</option>{['A', 'B', 'C', 'D', 'E', 'F'].map(t => <option key={t} value={t}>{t}</option>)}
                          </select>
                          <label title="スタッフ枠リーダー（平日当番免除）" style={{ marginLeft: 4 }}><input type="checkbox" checked={isLeader(months, ym, s.id)} onChange={e => actions.setLeader(s.id, e.target.checked)} style={{ verticalAlign: 'middle', margin: 0 }} />L</label>
                        </Fragment>
                      : (teamOf(months, ym, s.id) ? `チーム${teamOf(months, ym, s.id)}` : '') + (isLeader(months, ym, s.id) ? ' L' : '')}
                    {s.omura ? ' み' : ''}{wantsUrakami(s) ? ' 浦' : ''}{s.ueda ? ' 上' : ''}
                  </div>
                </td>
                {keys.map(k => {
                  const dow = dowOfKey(k); const hol = isHolidayKey(k);
                  const code = getCode(months, k, s.id);
                  const showPrivate = isAdmin || s.id === user.id;          // 他人の ✖／○ は本人と管理者だけに表示
                  const ng = showPrivate && isNg(months, k, s.id), wish = showPrivate && isWish(months, k, s.id);
                  const v = issueMap[`${k}|${s.id}`];
                  const editable = isAdmin || (s.id === user.id && !confirmed && !DUTY_CODES.includes(code));
                  const picking = (picker && picker.sid === s.id && picker.k === k) || (anchor && anchor.sid === s.id && anchor.k === k);
                  return (
                    <td key={k} onClick={() => editable && onCell(s, k)}
                      className={`cell ${dow === 6 ? 'sat' : ''} ${dow === 0 ? 'sun' : ''} ${hol ? 'hol' : ''} ${editable ? 'editable' : ''} ${v === 'error' ? 'viol' : v === 'warn' ? 'warnm' : ''} ${code && ng ? 'ngover' : ''} ${picking ? 'picking' : ''}`}
                      title={code && ng ? `${codeLabel(code)}（✖の日）` : ''}>
                      {code ? <Fragment><CodeChip code={code} small={codeLabel(code).length > 3} faint={DUTY_CODES.includes(code) && !isLocked(months, k, s.id)} />{ng && <span className="ng" style={{ fontSize: 10, marginLeft: 1 }}>✖</span>}</Fragment> : ng ? <span className="ng">✖</span> : wish ? <span className="wish">◎</span> : null}
                    </td>
                  );
                })}
              </tr>
            ))}
            {!people.length && <tr><td className="namecol" colSpan={keys.length + 1} style={{ padding: 16 }}>この月に在籍しているレジデントがいません。レジデント画面で在籍期間を確認してください。</td></tr>}
          </tbody>
        </table>
      </div>
      <Legend />
      {isAdmin && <IssueList issues={issues} />}

      {picker && (() => {
        const s = staff.find(x => x.id === picker.sid); const k = picker.k;
        const code = getCode(months, k, s.id); const ng = isNg(months, k, s.id);
        const set = async (c) => { await actions.setCell(k, s.id, c); setPicker(null); };
        const groups = isAdmin
          ? [...(isExtOnly(s) ? [] : [['当番', ['toban', 'w1', 'w2', 'h1', 'h2']]]), ['外勤', ['nakazawa', 'urakami', 'kinen']], ['病院勤務・外来', ['gairai', 'tochoku', 'ake', 'yakan', 'gsapo']]]
          : [['本人入力（外来期間・病院から指定された勤務）', ['gairai', 'tochoku', 'yakan', 'gsapo']]];
        return (
          <div className="backdrop" onClick={() => setPicker(null)}>
            <div className="modal" onClick={e => e.stopPropagation()}>
              <h3>{s.name}　{fmtMd(k)}{holidayName(k) ? `　${holidayName(k)}` : ''}</h3>
              <div className="muted">現在: {code ? `${codeLabel(code)}${DUTY_CODES.includes(code) ? (isLocked(months, k, s.id) ? '（確定）' : '（下書き）') : ''}` : ng ? '✖ 入れない日' : '空欄'}{code && ng ? '（✖の日に割当済み）' : ''}</div>
              {isAdmin && isExtOnly(s) && <div className="muted">外勤のみの人です。週末当番・平日オンコール・祝日当番は選べません。</div>}
              {!isAdmin && <div className="muted">当直を入れると翌日は自動で「明け」になります（明けの日は当番なし）。外サポ・夜間初期は翌日も通常勤務です。外来の日にも✖を付けられます。</div>}
              {groups.map(([g, cs]) => (
                <div key={g}>
                  <div className="muted" style={{ marginTop: 8 }}>{g}</div>
                  <div className="codegrid">{cs.map(c => <button key={c} className={`c-${c} ${code === c ? 'on' : ''}`} onClick={() => set(c)}>{codeLabel(c)}</button>)}</div>
                </div>
              ))}
              <div className="toolbar" style={{ marginTop: 6 }}>
                <button className="btn" onClick={async () => { await actions.toggleNg(k, s.id); setPicker(null); }}>{ng ? '✖ を外す' : '✖ にする'}</button>
                <button className="btn" disabled={!code} onClick={() => set(null)}>割当を消去</button>
                <div className="grow" />
                <button className="btn" onClick={() => setPicker(null)}>閉じる</button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}

/* ───────── 週末当番（3か月） ───────── */
function WeekendPanel({ ym, setYm, months, staff, isAdmin, push }) {
  const yms = rangeYms(ym, 3);
  const yearCounts = useMemo(() => countsFor(months, staff, fiscalYearOf(ym)), [months, staff, ym]);
  const blocks = useMemo(() => weekendBlocks(ym, 3), [ym]);
  const issues = useMemo(() => validate(months, staff, yms), [months, staff, ym]);
  const [busy, setBusy] = useState(false);
  const [clearMode, setClearMode] = useState('draft-w');
  const blockIssues = (b) => issues.filter(i => i.level !== 'info' && (i.key === b.satKey || b.days.includes(i.key)));
  const people = [];
  const seen = new Set();
  yms.forEach(m => listedIn(staff, m).forEach(s => { if (seen.has(s.id) || isExtOnly(s)) return; seen.add(s.id); people.push(s); }));
  const slotCount = (code) => Object.fromEntries(people.map(s => [s.id, blocks.reduce((n, b) => n + [b.satKey, b.days[2]].filter(k => getCode(months, k, s.id) === code).length, 0)]));
  const w1Count = slotCount('w1');
  const w2Count = slotCount('w2');

  const assign = async (b, slot, sid) => {
    const entries = entriesAssignBlock(months, staff, b, slot, sid);
    await writeEntries(entries);
    await unlockEntries(entries);
  };
  const assignDay = async (k, code, sid, extraKeys = []) => {
    let e = entriesAssignDay(months, staff, k, code, sid);
    extraKeys.forEach(x => { e = e.concat(entriesAssignDay(months, staff, x, code, sid)); });
    await writeEntries(e);
    await unlockEntries(e);
  };
  const statusFor = (b, slot) => (s) => {
    const free = b.days.every(k => weekendCellFree(months, k, s.id, slot));
    const inG = gairaiWeekendBetween(months, b, s.id) ? '外来中日' : gairaiWeekendEdge(months, b, s.id) ? '外来前後' : '';
    const ng = b.days.some(k => isNg(months, k, s.id));
    const parts = [];
    if (isOnLeave(s, b.ym)) parts.push('シフト外');
    if (isExtOnly(s)) parts.push('外勤のみ');
    if (ng) parts.push('✖'); else if (b.days.some(k => isWish(months, k, s.id))) parts.push('◎希望'); if (inG) parts.push(inG); else if (!free) parts.push('予定あり');
    if (slot === MIDORI && !s.omura) parts.push('みどり不可');
    if (teamOf(months, b.ym, s.id)) parts.push(`チーム${teamOf(months, b.ym, s.id)}`);
    return parts.join(' ');
  };
  const doDraft = async () => {
    setBusy(true);
    try {
      const { entries, skipped } = draftWeekends(months, staff, ym, 3);
      await writeEntries(entries);
      await unlockEntries(entries);
      const made = entries.filter(e => e.code).length;
      push(made ? `週末当番の下書きを作成しました（${made / 3} 枠）` : '入れ直す下書きはありません', made ? 'success' : 'info');
      skipped.forEach(s => push(s, 'warn'));
    } catch (e) { push(`下書きに失敗: ${e.message}`, 'error'); }
    setBusy(false);
  };
  const doClear = async () => {
    const range = `${fmtYm(yms[0])}〜${fmtYm(yms[2])}`;
    const wKeys = blocks.filter(b => !isBlockSpecial(months, b)).flatMap(b => b.days);
    let entries, label;
    if (clearMode === 'draft-w') { entries = entriesClearCodes(months, staff, wKeys, ['w1', 'w2'], true); label = '下書きの週末①②'; }
    else if (clearMode === 'all-w') { entries = entriesClearCodes(months, staff, wKeys, ['w1', 'w2']); label = '週末①②（確定も含む）'; }
    else {
      const extra = blocks.flatMap(b => b.days);
      entries = entriesClearCodes(months, staff, wKeys, ['w1', 'w2']).concat(entriesClearCodes(months, staff, extra, ['kinen', 'urakami']));
      label = '週末①②・記念・浦上（確定も含む）';
    }
    if (!confirm(`${range} の${label}を消しますか？（別枠の週末①②は残します）`)) return;
    await writeEntries(entries);
    await unlockEntries(entries);
    push('消去しました', 'info');
  };

  return (
    <div className="page">
      <div className="toolbar">
        <MonthNav ym={ym} setYm={setYm} label={(y) => `${fmtYm(y)}〜`} />
        <span className="muted">{fmtYm(yms[0])} 〜 {fmtYm(yms[2])} の3か月（締切 {fmtMd(deadlineOf(yms[0], months))}）</span>
        <div className="grow" />
        {isAdmin && <Fragment>
          <button className="btn sm primary" disabled={busy} onClick={doDraft}>空欄と下書きを自動下書き</button>
          <select className="sel" value={clearMode} onChange={e => setClearMode(e.target.value)}>
            <option value="draft-w">下書きの週末①②だけ消す</option>
            <option value="all-w">週末①②を全部消す（確定も含む）</option>
            <option value="all">記念・浦上も含めて全部消す</option>
          </select>
          <button className="btn sm danger" onClick={doClear}>この範囲を消去</button>
        </Fragment>}
      </div>
      <p className="note">{codeLabel(MIDORI)}＝みどり兼任（大村在住者）、{codeLabel(OTHER_W)}＝{codeLabel(MIDORI)}と別チーム。金土日を同じ2人が通しで担当します。自動下書きは、2週連続を先に避けます。そのうえで外来の前後の週末は、別チーム同士なら入れられます。同じチームで外来の前後の週末には入れません。ほかに入れる人がいないときだけ、外来の中日にも入れます。月をまたぐ場合も同じです。前後と中日に入ったときは注意が出ます。その次に別チームを選びます。そのうえで、祝日当番（GW・SW・年末年始を除く）や浦上の前後の週はなるべく外し、週末①または週末②が少ない人を優先し、週末①と週末②の合計が偏らないようにします。祝日の回数は、この比較に含めません。同じ月の回数は、そのあとで見ます。在籍期間が年度を通していない人と、シフト外の期間がある人は、この合計の比較から外します。外来の日に当番が入ったあとで入れ直すと、当番を外した日は外来に戻します。手入力も自動下書きも最初は薄い色の下書きです。枠の「確定」を押すと濃い色になり、自動下書きでは入れ替わりません。確定した枠も手では消せます。別枠（GW・SW・年末年始）の週末は「祝日・連休」画面で日ごとに調整し、②は複数人入れられます。</p>
      <div className="toolbar" style={{ gap: 6 }}>
        <span className="muted">{codeLabel('w1')}</span>
        {people.map(s => <span key={s.id} className="pill">{s.name} {w1Count[s.id]}</span>)}
      </div>
      <div className="toolbar" style={{ gap: 6 }}>
        <span className="muted">{codeLabel('w2')}</span>
        {people.map(s => <span key={s.id} className="pill">{s.name} {w2Count[s.id]}</span>)}
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table className="list" style={{ minWidth: 1320 }}>
          <thead><tr><th>週末（金〜日）</th><th>別枠</th><th>{codeLabel(MIDORI)}（みどり）</th><th>{codeLabel(OTHER_W)}</th><th>記念（第1土）</th><th>浦上（第2土日）</th><th>状態</th></tr></thead>
          <tbody>
            {blocks.map(b => {
              const special = isBlockSpecial(months, b);
              const people = listedIn(staff, b.ym);
              const w1 = holdersOf(months, b.satKey, 'w1', staff)[0] || '';
              const w2ids = holdersOf(months, b.satKey, 'w2', staff);
              const w2 = w2ids[0] || '';
              const kin = holdersOf(months, b.satKey, 'kinen', staff)[0] || '';
              const ur = holdersOf(months, b.satKey, 'urakami', staff)[0] || '';
              const namesOf = (ids) => ids.map(id => staff.find(s => s.id === id)?.name || id).join('・') || '—';
              const bi = shownIssues(blockIssues(b));
              const hasErr = bi.some(i => i.level === 'error');
              const holNote = b.days.map(k => holidayName(k) ? `${fmtMd(k)}${holidayName(k)}` : '').filter(Boolean).join(' ');
              return (
                <tr key={b.satKey} className={special ? 'special' : ''}>
                  <td className="date">{fmtMd(b.days[0])}〜{fmtMd(b.days[2])}{holNote && <div className="muted">{holNote}</div>}</td>
                  <td>
                    {isAdmin
                      ? <label style={{ whiteSpace: 'nowrap' }}><input type="checkbox" checked={special} onChange={e => patchMonth(b.ym, { special: { [b.satKey]: e.target.checked } })} /> {b.specialAuto || (special ? '別枠' : '')}</label>
                      : (special ? (b.specialAuto || '別枠') : '')}
                  </td>
                  {special ? <td colSpan={2}>
                    {b.days.map(k => <div key={k} className="muted">{fmtMd(k)}　①{namesOf(holdersOf(months, k, 'w1', staff))}　②{namesOf(holdersOf(months, k, 'w2', staff))}</div>)}
                    <div className="muted">祝日・連休 画面で日ごとに割当（②は複数人可）</div>
                  </td> : <Fragment>
                    <td><SlotCell months={months} keys={b.days} code={MIDORI} sid={MIDORI === 'w1' ? w1 : w2} isAdmin={isAdmin}>
                      {tone => <PersonSelect className={tone} value={MIDORI === 'w1' ? w1 : w2} disabled={!isAdmin} people={forOncall(people, MIDORI === 'w1' ? w1 : w2)} statusOf={statusFor(b, MIDORI)} onChange={sid => assign(b, MIDORI, sid)} />}
                    </SlotCell></td>
                    <td><SlotCell months={months} keys={b.days} code={OTHER_W} sid={MIDORI === 'w1' ? w2 : w1} isAdmin={isAdmin}>
                      {tone => <PersonSelect className={tone} value={MIDORI === 'w1' ? w2 : w1} disabled={!isAdmin} people={forOncall(people, MIDORI === 'w1' ? w2 : w1)} statusOf={statusFor(b, OTHER_W)} onChange={sid => assign(b, OTHER_W, sid)} />}
                    </SlotCell></td>
                  </Fragment>}
                  <td>{b.isFirstSat
                    ? <SlotCell months={months} keys={[b.satKey]} code="kinen" sid={kin} isAdmin={isAdmin}>
                        {tone => <PersonSelect className={tone} value={kin} disabled={!isAdmin} people={people.filter(s => s.ueda || s.id === kin)} placeholder="なし"
                          statusOf={s => (s.id === w1 || w2ids.includes(s.id)) ? '週末当番' : isNg(months, b.satKey, s.id) ? '✖' : ''}
                          onChange={sid => assignDay(b.satKey, 'kinen', sid)} />}
                      </SlotCell>
                    : <span className="muted">—</span>}</td>
                  <td>{b.isSecondSat
                    ? <SlotCell months={months} keys={[b.satKey, b.days[2]]} code="urakami" sid={ur} isAdmin={isAdmin}>
                        {tone => <PersonSelect className={tone} value={ur} disabled={!isAdmin} people={people} placeholder="—"
                          statusOf={s => { const c = getCode(months, b.satKey, s.id), c2 = getCode(months, b.days[2], s.id); const busy = (c && !['gairai', 'urakami'].includes(c)) || (c2 && !['gairai', 'urakami'].includes(c2)); return `${isNg(months, b.satKey, s.id) || isNg(months, b.days[2], s.id) ? '✖ ' : busy ? '予定あり ' : !wantsUrakami(s) ? '希望なし ' : ''}年${yearCounts[s.id]?.urakami || 0}回`; }}
                          onChange={sid => assignDay(b.satKey, 'urakami', sid, [b.days[2]])} />}
                      </SlotCell>
                    : <span className="muted">—</span>}</td>
                  <td>{hasErr ? <span className="pill err">違反 {bi.filter(i => i.level === 'error').length}</span> : bi.length ? <span className="pill warn">注意 {bi.length}</span> : (special || (w1 && w2)) ? <span className="pill ok">OK</span> : <span className="pill">未割当</span>}
                    {bi.map((i, n) => <div key={n} className="muted" style={{ color: i.level === 'error' ? 'var(--danger)' : 'var(--warn)' }}>{i.msg.replace(/^[^ ]+ /, '')}</div>)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ───────── 平日当番（1か月） ───────── */
function WeekdayPanel({ ym, setYm, months, staff, isAdmin, push }) {
  const keys = monthKeys(ym);
  const people = useMemo(() => listedIn(staff, ym), [staff, ym]);
  const issues = useMemo(() => validate(months, staff, [ym]), [months, staff, ym]);
  const [busy, setBusy] = useState(false);
  const [clearMode, setClearMode] = useState('draft');
  const rows = keys.filter(k => isTobanDay(k) || (dowOfKey(k) === 1 && !isHolidayKey(k)));
  const dayIssues = (k) => issues.filter(i => i.level !== 'info' && i.key === k && ['toban', 'nakazawa'].some(c => i.msg.includes(codeLabel(c))));
  const stTb = (k) => (s) => isExtOnly(s) ? '外勤のみ' : isOnLeave(s, ym) ? 'シフト外' : isNg(months, k, s.id) ? '✖' : isWish(months, k, s.id) ? '◎希望' : gairaiAround(months, k, s.id, 1) ? '外来' : (getCode(months, k, s.id) && getCode(months, k, s.id) !== 'toban') ? codeLabel(getCode(months, k, s.id)) : '';
  const stNz = (k) => (s) => isOnLeave(s, ym) ? 'シフト外' : gairaiAround(months, k, s.id, 3) ? '外来' : isNg(months, k, s.id) ? '✖' : '外来以外';
  const doDraft = async () => {
    setBusy(true);
    try {
      const { entries, skipped } = draftMonth(months, staff, ym);
      await writeEntries(entries);
      await unlockEntries(entries);
      const made = entries.filter(e => e.code).length;
      push(made ? `${fmtYm(ym)} の平日当番・外勤を下書きしました（${made} 件）` : '入れ直す下書きはありません', made ? 'success' : 'info');
      skipped.forEach(s => push(s, 'warn'));
    } catch (e) { push(`下書きに失敗: ${e.message}`, 'error'); }
    setBusy(false);
  };
  const doClear = async () => {
    let entries, label;
    if (clearMode === 'draft') { entries = entriesClearCodes(months, staff, keys, ['toban', 'nakazawa'], true); label = '下書きの平日当番・中澤'; }
    else if (clearMode === 'toban') { entries = entriesClearCodes(months, staff, keys, ['toban']); label = '平日当番（確定も含む）'; }
    else { entries = entriesClearCodes(months, staff, keys, ['toban', 'nakazawa']); label = '平日当番と中澤（確定も含む）'; }
    if (!confirm(`${fmtYm(ym)} の${label}を消しますか？`)) return;
    await writeEntries(entries);
    await unlockEntries(entries);
    push('消去しました', 'info');
  };
  const count = Object.fromEntries(people.map(s => [s.id, keys.filter(k => getCode(months, k, s.id) === 'toban').length]));
  return (
    <div className="page">
      <div className="toolbar">
        <MonthNav ym={ym} setYm={setYm} />
        <span className="muted">月〜木 1日1人（金〜日は週末当番）　締切 {fmtMd(deadlineOf(ym, months))}</span>
        <div className="grow" />
        {isAdmin && <Fragment>
          <button className="btn sm primary" disabled={busy} onClick={doDraft}>空欄と下書きを自動下書き</button>
          <select className="sel" value={clearMode} onChange={e => setClearMode(e.target.value)}>
            <option value="draft">下書きだけ消す（平日当番・中澤）</option>
            <option value="toban">平日当番を全部消す（確定も含む）</option>
            <option value="all">中澤も含めて全部消す</option>
          </select>
          <button className="btn sm danger" onClick={doClear}>この月を消去</button>
        </Fragment>}
      </div>
      <p className="note">手入力も自動下書きも最初は薄い色の下書きです。枠の「確定」を押すと濃い色になり、自動下書きでは入れ替わりません。確定した枠も手では消せます。</p>
      <div className="toolbar" style={{ gap: 6 }}>
        {people.filter(s => !isExtOnly(s)).map(s => <span key={s.id} className="pill">{s.name} {count[s.id]}</span>)}
      </div>
      <table className="list" style={{ minWidth: 760 }}>
        <thead><tr><th>日付</th><th>平日当番</th><th>中澤（月曜・外来チーム）</th><th>状態</th></tr></thead>
        <tbody>
          {rows.map(k => {
            const dow = dowOfKey(k);
            const tb = holdersOf(months, k, 'toban', staff)[0] || '';
            const nz = holdersOf(months, k, 'nakazawa', staff)[0] || '';
            const di = shownIssues(dayIssues(k));
            return (
              <tr key={k}>
                <td className="date">{fmtMd(k)}{isSpecialWeekday(k) && <div><span className="pill warn">別枠 {specialNameOf(k)}・自動下書き対象外</span></div>}</td>
                <td>{isTobanDay(k) ? <SlotCell months={months} keys={[k]} code="toban" sid={tb} isAdmin={isAdmin}>
                  {tone => <PersonSelect className={tone} value={tb} disabled={!isAdmin} people={forOncall(people, tb)} statusOf={stTb(k)} onChange={async sid => { const e = entriesAssignDay(months, staff, k, 'toban', sid); await writeEntries(e); await unlockEntries(e); }} />}
                </SlotCell> : <span className="muted">—</span>}</td>
                <td>{dow === 1 ? <SlotCell months={months} keys={[k]} code="nakazawa" sid={nz} isAdmin={isAdmin}>
                  {tone => <PersonSelect className={tone} value={nz} disabled={!isAdmin} people={people} statusOf={stNz(k)} onChange={async sid => { const e = entriesAssignDay(months, staff, k, 'nakazawa', sid); await writeEntries(e); await unlockEntries(e); }} />}
                </SlotCell> : <span className="muted">—</span>}</td>
                <td>{di.length ? di.map((i, n) => <div key={n} className="muted" style={{ color: i.level === 'error' ? 'var(--danger)' : 'var(--warn)' }}>{i.msg.replace(/^[^ ]+ /, '')}</div>) : (tb ? <span className="pill ok">OK</span> : <span className="pill">未割当</span>)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/* ───────── 祝日・連休（別枠） ───────── */
function HolidayPanel({ ym, setYm, months, staff, isAdmin, push }) {
  const yms = rangeYms(ym, 3);
  const blocks = useMemo(() => weekendBlocks(ym, 3), [ym]);
  const items = useMemo(() => {
    const out = [];
    yms.forEach(y => monthKeys(y).forEach(k => {
      const holAssigned = holdersOf(months, k, 'h1', staff).length || holdersOf(months, k, 'h2', staff).length;
      if (isWeekdayHoliday(k) || holAssigned) out.push({ k, kind: 'hol', codes: ['h1', 'h2'], label: holidayName(k) || '祝日当番', special: specialNameOf(k) });
      else if (isSpecialWeekday(k)) {
        const b = blockOfDay(k);
        if (!(b && isBlockSpecial(months, b))) out.push({ k, kind: 'wd', codes: ['w1', 'w2'], label: '平日（連休中）', special: specialNameOf(k) });
      }
    }));
    blocks.forEach(b => { if (isBlockSpecial(months, b)) b.days.forEach(k => { if (!isWeekdayHoliday(k) && !holdersOf(months, k, 'h1', staff).length && !holdersOf(months, k, 'h2', staff).length) out.push({ k, kind: 'wk', codes: ['w1', 'w2'], label: '週末（別枠）', special: b.specialAuto || '別枠' }); }); });
    return out.sort((a, b) => a.k.localeCompare(b.k));
  }, [ym, months, staff]);
  const st = (k, code) => (s) => isExtOnly(s) && ONCALL_CODES.includes(code) ? '外勤のみ' : isNg(months, k, s.id) ? '✖' : gairaiAround(months, k, s.id, 1) ? '外来' : (getCode(months, k, s.id) && getCode(months, k, s.id) !== code) ? codeLabel(getCode(months, k, s.id)) : ((code === MIDORI || code === MIDORI_H) && !s.omura ? '大村外' : '');
  const addSecond = async (k, code, sid) => {
    const e = entriesAddDay(months, k, code, sid);
    if (!e.length) return;
    await writeEntries(e);
    await unlockEntries(e);
  };
  const removeSecond = async (k, sid) => {
    const e = entriesRemoveDay(months, k, sid);
    await writeEntries(e);
    await unlockEntries(e);
  };
  return (
    <div className="page">
      <div className="toolbar">
        <MonthNav ym={ym} setYm={setYm} label={(y) => `${fmtYm(y)}〜`} />
        <span className="muted">{fmtYm(yms[0])} 〜 {fmtYm(yms[2])} の祝日と別枠（GW・SW・年末年始）</span>
      </div>
      <p className="note">GW・年末年始の平日と別枠の週末は自動下書きの対象外なので、ここで日ごとに決めます。祝日は祝日①②、連休中の平日と別枠の週末は週末①②です（通常の週末のように3日通しの制約はかけません）。勤務表で祝日①②を入れた日も、ここに祝日当番として出ます。②は「追加」で複数人入れられます。{codeLabel(MIDORI_H)}・{codeLabel(MIDORI)}はみどり兼任（大村在住者）です。</p>
      {!items.length && <p className="note">この期間に祝日・別枠はありません。</p>}
      {items.length > 0 && (
        <table className="list" style={{ minWidth: 920 }}>
          <thead><tr><th>日付</th><th>名称</th><th>①{MIDORI === 'w1' ? '（みどり）' : ''}</th><th>②{MIDORI === 'w2' ? '（みどり）' : ''}（複数可）</th></tr></thead>
          <tbody>
            {items.map(it => {
              const people = listedIn(staff, ymOfKey(it.k));
              const [c1, c2] = it.codes;
              const v1 = holdersOf(months, it.k, c1, staff)[0] || '';
              const v2s = c2 ? holdersOf(months, it.k, c2, staff) : [];
              const show2 = c2 && (it.kind === 'wk' || it.kind === 'wd' || RULES.holidaySlots >= 2);
              return (
                <tr key={it.k} className={it.special ? 'special' : ''}>
                  <td className="date">{fmtMd(it.k)}</td>
                  <td>{it.label}{it.special ? <span className="pill warn" style={{ marginLeft: 6 }}>{it.special}</span> : ''}</td>
                  <td><SlotCell months={months} keys={[it.k]} code={c1} sid={v1} isAdmin={isAdmin}>
                    {tone => <PersonSelect className={tone} value={v1} disabled={!isAdmin} people={ONCALL_CODES.includes(c1) ? forOncall(people, v1) : people} statusOf={st(it.k, c1)} onChange={async sid => { const e = entriesAssignDay(months, staff, it.k, c1, sid); await writeEntries(e); await unlockEntries(e); }} />}
                  </SlotCell></td>
                  <td>{show2 ? <MultiSecondCell months={months} k={it.k} code={c2} holders={v2s} people={people.filter(s => !isExtOnly(s))} staff={staff} isAdmin={isAdmin} statusOf={st(it.k, c2)}
                    onAdd={sid => addSecond(it.k, c2, sid)} onRemove={sid => removeSecond(it.k, sid)} /> : <span className="muted">—</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

/* ───────── マイ予定（本人だけの入力画面） ───────── */
function MyPanel({ ym, setYm, months, staff, user, actions, push }) {
  const keys = monthKeys(ym);
  const md = months[ym] || {};
  const confirmed = !!md.confirmed;
  const me = user;
  const [mode, setMode] = useState('pref');      // 'gairai' | 'fixed' | 'pref'
  const [anchor, setAnchor] = useState(null);    // 外来モードの始点
  const [picker, setPicker] = useState(null);    // 病院勤務モードで開いている日
  const [profile, setProfile] = useState(!me.profileDone && !me.noDuty);   // 初回はマイ設定を開く
  const firstDow = dowOfKey(keys[0]);
  const cellsArr = [...Array(firstDow).fill(null), ...keys];
  while (cellsArr.length % 7) cellsArr.push(null);
  const weeks = []; for (let i = 0; i < cellsArr.length; i += 7) weeks.push(cellsArr.slice(i, i + 7));

  // その日の状態：割当済 / 病院勤務（入れない） / 外来（○◎✖も付けられる） / 木曜当直の週末 / 自由
  const stateOf = (k) => {
    const code = getCode(months, k, me.id);
    const pref = isNg(months, k, me.id) ? 'ng' : isWish(months, k, me.id) ? 'wish' : 'ok';
    if (DUTY_CODES.includes(code)) return { kind: 'assigned', code };
    if (code === 'gairai') return { kind: 'gairai', code, pref };
    if (code) return { kind: 'blocked', code };
    const dow = dowOfKey(k);
    if (dow >= 5 || dow === 0) { const fri = keyPlus(k, dow === 0 ? -2 : dow === 6 ? -1 : 0); if (tochokuBefore(months, fri, me.id)) return { kind: 'blocked', code: null, why: '木曜当直' }; }
    return { kind: 'free', pref };
  };
  const prefKeys = keys.filter(k => { const st = stateOf(k); return st.kind === 'free' || st.kind === 'gairai'; });
  const ngCount = prefKeys.filter(k => stateOf(k).pref === 'ng').length, wishCount = prefKeys.filter(k => stateOf(k).pref === 'wish').length;
  const gairaiCount = keys.filter(k => getCode(months, k, me.id) === 'gairai').length;
  const mine = keys.filter(k => DUTY_CODES.includes(getCode(months, k, me.id))).map(k => ({ k, code: getCode(months, k, me.id) }));

  const locked = me.role !== 'admin' && isPastDeadline(ym, months);
  const onDay = async (k) => {
    if (locked) { push(`締切（${fmtMd(deadlineOf(ym, months))}）を過ぎています。変更は管理者に依頼してください`, 'warn'); return; }
    const st = stateOf(k);
    if (mode === 'gairai') {
      if (!anchor) { setAnchor(k); return; }
      const [a, b] = [anchor, k].sort();
      const ks = keys.filter(x => x >= a && x <= b);
      const clearing = getCode(months, anchor, me.id) === 'gairai';
      const blocked = ks.filter(x => { const c = getCode(months, x, me.id); return DUTY_CODES.includes(c) || (clearing ? c !== 'gairai' : (c && c !== 'gairai')); });
      const targets = ks.filter(x => !blocked.includes(x));
      await writeEntries(targets.map(x => ({ ym, sid: me.id, d: dayOfKey(x), code: clearing ? null : 'gairai' })));
      setAnchor(null);
      push(clearing ? `${fmtMd(a)}〜${fmtMd(b)} の外来を消しました` : `${fmtMd(a)}〜${fmtMd(b)} を外来にしました${blocked.length ? `（${blocked.length}日は他の予定があるため変更なし）` : ''}`, 'success');
      return;
    }
    if (st.kind === 'assigned') { push(`${codeLabel(st.code)} が割り当てられている日です。変更は管理者に連絡してください`, 'warn'); return; }
    if (mode === 'fixed') { setPicker(k); return; }
    // 希望モード：○ → ◎ → ✖ → ○（外来の日も、浦上・中澤の判断用に✖を付けられる）
    if (st.kind === 'blocked') { push(st.why ? `${st.why}のため、この週末の当番には入れません` : `${codeLabel(st.code)} の日です。外して希望を入れる場合は「当直・夜間初期・外サポ」で消去してください`, 'info'); return; }
    if (confirmed) push('この月は確定済みです。変更は管理者に連絡してください', 'warn');
    if (st.pref === 'ok') await actions.toggleWish(k, me.id);
    else if (st.pref === 'wish') await actions.toggleNg(k, me.id);    // toggleNg は ◎ を外して ✖ にする
    else await actions.toggleNg(k, me.id);                            // ✖ を外す → ○
  };
  const modeBtn = (id, label) => <button className={`btn sm ${mode === id ? 'primary' : ''}`} onClick={() => { setMode(id); setAnchor(null); }}>{label}</button>;

  return (
    <div className="page">
      <div className="toolbar">
        <MonthNav ym={ym} setYm={setYm} />
        <span className={`pill ${confirmed ? 'ok' : ''}`}>{confirmed ? '確定' : '受付中'}</span>
        <span className="muted">締切 {fmtMd(deadlineOf(ym, months))}</span>
        <div className="grow" />
        <button className="btn sm" onClick={() => setProfile(true)}>自分の設定</button>
        {locked && <span className="pill err">締切後（管理者のみ変更可）</span>}
        <button className={`btn sm ${md.submitted?.[me.id] ? 'accent' : 'primary'}`} disabled={locked} onClick={async () => { await patchMonth(ym, { submitted: { [me.id]: md.submitted?.[me.id] ? FV.delete() : Date.now() } }); push(md.submitted?.[me.id] ? '入力完了を取り消しました' : `${fmtYm(ym)} の入力を完了しました`, 'success'); }}>
          {md.submitted?.[me.id] ? '✓ 入力完了（取り消す）' : 'この月の入力を完了する'}
        </button>
      </div>
      <div className="toolbar" style={{ gap: 6 }}>
        <span className="muted">入力するもの：</span>
        {modeBtn('gairai', `1. 外来期間${gairaiCount ? `（${gairaiCount}日）` : ''}`)}
        {modeBtn('fixed', '2. 当直・夜間初期・外サポ')}
        {modeBtn('pref', `3. 当番の希望（◎${wishCount}・✖${ngCount}）`)}
      </div>
      {mode === 'gairai' && <p className="note">{anchor ? `始点 ${fmtMd(anchor)} を選びました。終点の日をタップしてください。` : '外来チームの期間を入れます。始まりの日 → 終わりの日の順にタップしてください（外来の日から始めると、その期間の外来を消します）。'}</p>}
      {mode === 'fixed' && <p className="note">病院から指定された 当直・夜間初期（夜間急患センター）・外サポ の日をタップして入れてください。当直を入れると翌日は自動で「明け」になります。</p>}
      {mode === 'pref' && <p className="note">残った日が当番に入れる日です。すべて <span className="wish">○</span>（可）が初期値で、タップするたびに <span className="wish">◎</span>（とても希望）→ <span className="ng">✖</span>（できない）→ <span className="wish">○</span> と切り替わります。外来の日も同じように✖を付けられます（浦上・中澤の候補から外れます）。</p>}

      <div className="mycal">
        {['日', '月', '火', '水', '木', '金', '土'].map((d, i) => <div key={d} className={`myhead ${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}`}>{d}</div>)}
        {weeks.map((w, wi) => w.map((k, i) => {
          if (!k) return <div key={`${wi}-${i}`} className="myday empty" />;
          const st = stateOf(k);
          const hol = holidayName(k), dow = dowOfKey(k);
          const cls = ['myday', dow === 0 || hol ? 'sun' : dow === 6 ? 'sat' : '', st.kind === 'blocked' || st.kind === 'gairai' ? 'is-blocked' : '', st.kind === 'assigned' ? 'is-assigned' : '',
            st.pref === 'ng' ? 'is-ng' : '', st.pref === 'wish' ? 'is-wish' : '', (anchor === k || picker === k) ? 'picking' : ''].join(' ');
          return (
            <button key={k} className={cls} onClick={() => onDay(k)}>
              <div className="mydn">{dayOfKey(k)}{hol && <span className="myhol">{hol}</span>}</div>
              <div className="mybody">
                {st.kind === 'assigned' && <Fragment><CodeChip code={st.code} small={codeLabel(st.code).length > 3} faint={!isLocked(months, k, me.id)} /><div className="muted" style={{ fontSize: 9 }}>{isLocked(months, k, me.id) ? '確定' : '下書き'}</div></Fragment>}
                {st.kind === 'blocked' && (st.code ? <CodeChip code={st.code} small={codeLabel(st.code).length > 3} /> : <span className="muted" style={{ fontSize: 10 }}>{st.why}<br />週末×</span>)}
                {st.kind === 'gairai' && <Fragment><CodeChip code="gairai" small />{st.pref === 'ng' ? <span className="ng mark">✖</span> : st.pref === 'wish' ? <span className="wish mark">◎</span> : null}</Fragment>}
                {st.kind === 'free' && (st.pref === 'ng' ? <span className="ng mark">✖</span> : st.pref === 'wish' ? <span className="wish mark">◎</span> : <span className="ok mark">○</span>)}
              </div>
            </button>
          );
        }))}
      </div>
      {mine.length > 0 && <div className="section"><h2>この月の自分の当番</h2>
        <div className="toolbar" style={{ gap: 6 }}>{mine.map(({ k, code }) => <span key={k} className="pill">{fmtMd(k)} {codeLabel(code)}</span>)}</div></div>}

      {profile && <ProfileModal me={me} push={push} onClose={() => setProfile(false)} />}
      {picker && (() => {
        const k = picker; const code = getCode(months, k, me.id);
        const done = () => setPicker(null);
        return (
          <div className="backdrop" onClick={done}>
            <div className="modal" onClick={e => e.stopPropagation()}>
              <h3>{fmtMd(k)}{holidayName(k) ? `　${holidayName(k)}` : ''}</h3>
              <div className="muted">現在: {code ? codeLabel(code) : '空欄'}</div>
              <div className="codegrid" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
                {SELF_CODES.map(c => <button key={c} className={`c-${c} ${code === c ? 'on' : ''}`} onClick={async () => { await actions.setCell(k, me.id, c); done(); }}>{codeLabel(c)}</button>)}
              </div>
              <div className="toolbar" style={{ marginTop: 6 }}>
                <button className="btn" disabled={!code} onClick={async () => { await actions.setCell(k, me.id, null); done(); }}>消去</button>
                <div className="grow" />
                <button className="btn" onClick={done}>閉じる</button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}

/* ───────── 提出状況（管理者） ───────── */
function StatusPanel({ ym, setYm, months, staff }) {
  const keys = monthKeys(ym);
  const md = months[ym] || {};
  const people = activeIn(staff, ym);
  const cnt = (sid, f) => keys.filter(k => f(k)).length;
  const rows = people.map(s => ({
    s, done: !!md.submitted?.[s.id],
    gairai: cnt(s.id, k => getCode(months, k, s.id) === 'gairai'),
    fixed: cnt(s.id, k => ['tochoku', 'yakan', 'gsapo'].includes(getCode(months, k, s.id))),
    wish: cnt(s.id, k => isWish(months, k, s.id)), ng: cnt(s.id, k => isNg(months, k, s.id)),
  })).map(r => ({ ...r, touched: r.gairai + r.fixed + r.wish + r.ng > 0 }));
  const doneN = rows.filter(r => r.done).length;
  const undone = rows.filter(r => !r.done);
  return (
    <div className="page">
      <div className="toolbar">
        <MonthNav ym={ym} setYm={setYm} />
        <span className={`pill ${doneN === rows.length ? 'ok' : 'warn'}`}>入力完了 {doneN} / {rows.length} 名</span>
        <span className="muted">締切 {fmtMd(deadlineOf(ym, months))}{md.deadline ? '（変更済）' : ''}</span>
        <label className="muted">締切を変更 <input type="date" className="inp" value={deadlineOf(ym, months)} onChange={e => e.target.value && patchMonth(ym, { deadline: e.target.value })} /></label>
        {md.deadline && <button className="btn sm" onClick={() => patchMonth(ym, { deadline: FV.delete() })}>既定に戻す</button>}
        {isPastDeadline(ym, months) && <span className="pill err">締切後：レジデントは変更不可</span>}
      </div>
      {undone.length > 0 && <p className="note">未完了：{undone.map(r => r.s.name).join('・')}　（「何か入力あり」でも「入力完了」を押していない人は未完了です）</p>}
      <table className="list">
        <thead><tr><th>氏名</th><th>入力完了</th><th style={{ textAlign: 'right' }}>外来</th><th style={{ textAlign: 'right' }}>当直・夜間初期・外サポ</th><th style={{ textAlign: 'right' }}>◎ 希望</th><th style={{ textAlign: 'right' }}>✖ 不可</th><th>希望する外勤先</th></tr></thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.s.id}>
              <td>{r.s.name}</td>
              <td>{r.done ? <span className="pill ok">完了</span> : r.touched ? <span className="pill warn">入力途中</span> : <span className="pill err">未入力</span>}</td>
              <td className="num">{r.gairai}</td><td className="num">{r.fixed}</td><td className="num">{r.wish}</td><td className="num">{r.ng}</td>
              <td className="muted">{[wantsUrakami(r.s) ? '浦上' : '', r.s.omura ? 'みどり' : '', r.s.ueda ? '上田記念' : ''].filter(Boolean).join('・') || '—'}{r.s.profileDone ? '' : '（未設定）'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ───────── レジデント ───────── */
function StaffPanel({ staff, months, ym, user, isAdmin, push }) {
  const [editing, setEditing] = useState(null);   // staff object or 'new'
  const sorted = [...staff].sort((a, b) => (a.status === b.status ? 0 : a.status === 'active' ? -1 : 1) || (a.colorIndex ?? 0) - (b.colorIndex ?? 0));
  const save = async (data) => {
    const rec = { name: data.name.trim(), email: (data.email || '').trim(), omura: !!data.omura, urakami: data.urakami !== false, ueda: !!data.ueda, noDuty: !!data.noDuty, extOnly: !!data.extOnly, startYm: data.startYm || '', endYm: data.endYm || '', leaveStartYm: data.leaveStartYm || '', leaveEndYm: data.leaveEndYm || '', role: data.role || 'staff', status: data.status || 'active' };
    if (!rec.name) { push('氏名を入力してください', 'warn'); return; }
    if (rec.leaveStartYm && rec.leaveEndYm && rec.leaveEndYm < rec.leaveStartYm) { push('シフト外の終了は、開始と同じ月かそれより後にしてください', 'warn'); return; }
    if (data.id) await staffCol().doc(data.id).update(rec);
    else {
      const id = 'r' + Date.now().toString(36);
      await staffCol().doc(id).set({ ...rec, id, colorIndex: staff.length % AV.length, createdAt: Date.now() });
    }
    push('保存しました', 'success'); setEditing(null);
  };
  const adminList = staff.filter(s => s.role === 'admin' && s.status === 'active');
  const admins = adminList.length;
  const [grantTo, setGrantTo] = useState('');
  const setRole = async (sid, role) => {
    if (role !== 'admin' && admins <= 1) { push('管理者が1人もいなくなるため解除できません。先に別の人を管理者にしてください', 'warn'); return; }
    await staffCol().doc(sid).update({ role });
    const nm = staff.find(x => x.id === sid)?.name;
    push(role === 'admin' ? `${nm} さんを管理者にしました` : `${nm} さんの管理者権限を解除しました`, 'success');
    setGrantTo('');
  };
  return (
    <div className="page">
      <div className="toolbar">
        <h2 style={{ margin: 0, fontSize: 16 }}>レジデント <span className="muted">{staff.filter(s => s.status === 'active').length} 名（管理者 {admins} 名）</span></h2>
        <div className="grow" />
        {isAdmin && <button className="btn sm primary" onClick={() => setEditing('new')}>レジデントを追加</button>}
      </div>
      <p className="note">希望する外勤先は各自が「マイ予定」の「自分の設定」で選びます（管理者はここでも編集可）。みどり → {codeLabel(MIDORI)}（大村市在住者のみ）、浦上 → 第2土日（年間均等）、上田記念 → 第1土曜AM の候補になります。外勤だけの人は、編集で「外勤のみ」にすると週末当番・平日オンコール・祝日当番の候補から外れます。</p>
      <div style={{ overflowX: 'auto' }}>
        <table className="list">
          <thead><tr><th>氏名</th><th>浦上</th><th>みどり</th><th>上田記念</th><th>PIN</th><th>在籍</th><th>{fmtYm(ym)} チーム</th><th>権限</th><th></th></tr></thead>
          <tbody>
            {sorted.map(s => (
              <tr key={s.id} style={{ opacity: s.status === 'active' ? 1 : .5 }}>
                <td><span style={{ display: 'inline-grid', placeItems: 'center', width: 22, height: 22, borderRadius: 5, background: avColor(s), color: '#fff', fontSize: 11, fontWeight: 700, marginRight: 8 }}>{s.name.slice(0, 1)}</span>{s.name}{s.email ? <div className="muted">{s.email}</div> : null}</td>
                <td>{wantsUrakami(s) ? '○' : ''}</td>
                <td>{s.omura ? '○' : ''}</td>
                <td>{s.ueda ? '○' : ''}</td>
                <td>{s.pinHash ? <span className="pill ok">設定済</span> : <span className="pill">未設定</span>}</td>
                <td className="muted">{s.noDuty ? '当番対象外' : `${s.startYm || '…'} 〜 ${s.endYm || '…'}`}{isExtOnly(s) ? <div>外勤のみ</div> : null}{leaveLabel(s) ? <div>{leaveLabel(s)}</div> : null}{s.status !== 'active' ? '（退職）' : ''}</td>
                <td className="muted">{teamOf(months, ym, s.id) || '—'}</td>
                <td>{s.role === 'admin' ? <span className="pill ok">管理者</span> : ''}</td>
                <td>{isAdmin && <button className="btn sm" onClick={() => setEditing(s)}>編集</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted" style={{ marginTop: 8 }}>チームの割当は勤務表の氏名欄（月ごと）で設定します。勤務移動や出産などで一時的に外す人は、編集の「シフト外」に期間を入れてください。削除や退職にはしません。</p>
      {isAdmin && (
        <div className="section">
          <h2>管理者権限の移譲</h2>
          <p className="note">労務担当のレジデントを管理者に追加すると、その人も自動下書き・割当・確定・Excel・カレンダー同期ができます。管理者は複数人にでき、自分の権限は最後の1人でなければ解除できます。</p>
          <div className="toolbar">
            <select className="sel" value={grantTo} onChange={e => setGrantTo(e.target.value)}>
              <option value="">管理者に追加する人を選択</option>
              {staff.filter(s => s.status === 'active' && s.role !== 'admin').map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <button className="btn primary" disabled={!grantTo} onClick={() => setRole(grantTo, 'admin')}>管理者に追加</button>
          </div>
          <div className="toolbar" style={{ gap: 6 }}>
            <span className="muted">現在の管理者：</span>
            {adminList.map(s => (
              <span key={s.id} className="pill ok">{s.name}{s.id === user.id ? '（自分）' : ''}
                <button className="btn sm" style={{ marginLeft: 6, padding: '0 6px' }} disabled={admins <= 1}
                  onClick={() => { if (confirm(`${s.name} さんの管理者権限を解除しますか？${s.id === user.id ? '（自分の権限を外すと、この画面の操作はできなくなります）' : ''}`)) setRole(s.id, 'staff'); }}>解除</button>
              </span>
            ))}
          </div>
        </div>
      )}
      {editing && <StaffModal
        onSetPin={async () => {
          const pin = prompt(`${editing.name} さんの初期PIN（数字4〜6桁）を入力してください。本人には個別に伝え、初回ログイン後に「自分の設定」で変更してもらいます。`);
          if (pin === null) return;
          if (!PIN_RE.test(pin)) { push('PINは数字4〜6桁です', 'warn'); return; }
          await staffCol().doc(editing.id).update({ pinHash: await pinHash(editing.id, pin), pinSetAt: Date.now(), pinByAdmin: true });
          push(`${editing.name} さんの初期PINを設定しました`, 'success'); setEditing(null);
        }}
        onResetPin={async () => { if (!confirm(`${editing.name} さんのPINをリセットしますか？ 次回ログイン時に新しいPINを設定してもらいます`)) return; await staffCol().doc(editing.id).update({ pinHash: FV.delete() }); push('PINをリセットしました', 'success'); setEditing(null); }}
        hasHistory={editing !== 'new' && Object.values(months).some(m => m?.cells?.[editing.id] && Object.keys(m.cells[editing.id]).length)}
        onDelete={async () => {
          const s = editing;
          if (s.role === 'admin' && admins <= 1) { push('最後の管理者は削除できません', 'warn'); return; }
          if (!confirm(`${s.name} さんを削除しますか？ この操作は取り消せません。過去の勤務表に残っている当番は「（削除済み）」として空欄扱いになります。`)) return;
          await staffCol().doc(s.id).delete();
          push(`${s.name} さんを削除しました`, 'success'); setEditing(null);
        }}
        init={editing === 'new' ? { name: '', email: '', omura: false, urakami: true, ueda: false, noDuty: false, extOnly: false, startYm: '', endYm: '', leaveStartYm: '', leaveEndYm: '', role: 'staff', status: 'active' } : editing}
        isSelf={editing !== 'new' && editing.id === user.id} lastAdmin={editing !== 'new' && editing.role === 'admin' && admins <= 1}
        onSave={save} onClose={() => setEditing(null)} />}
    </div>
  );
}
function HospitalChecks({ f, up }) {
  return (
    <div className="field">希望する外勤先
      <div className="checks" style={{ marginTop: 4 }}>
        <label><input type="checkbox" checked={f.urakami !== false} onChange={e => up('urakami', e.target.checked)} /> 浦上病院（第2土日・年間均等）</label>
        <label><input type="checkbox" checked={!!f.omura} onChange={e => up('omura', e.target.checked)} /> みどりグループ（大村市在住者のみ・{codeLabel(MIDORI)}と兼任）</label>
        <label><input type="checkbox" checked={!!f.ueda} onChange={e => up('ueda', e.target.checked)} /> 上田記念クリニック（第1土曜AM・希望者のみ）</label>
      </div>
    </div>
  );
}
function ProfileModal({ me, onClose, push }) {
  const [f, setF] = useState({ urakami: me.urakami !== false, omura: !!me.omura, ueda: !!me.ueda });
  const up = (k, v) => setF(x => ({ ...x, [k]: v }));
  const [newPin, setNewPin] = useState('');
  const save = async () => {
    const upd = { ...f, profileDone: true };
    if (newPin) { if (!PIN_RE.test(newPin)) { push('PINは数字4〜6桁です', 'warn'); return; } upd.pinHash = await pinHash(me.id, newPin); upd.pinSetAt = Date.now(); }
    await staffCol().doc(me.id).update(upd); push('保存しました', 'success'); onClose();
  };
  return (
    <div className="backdrop" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <h3>{me.name} さんの設定</h3>
        <p className="note">希望する外勤先にチェックを入れてください。ここで選んだものだけが当番の候補になります（あとから変更できます）。</p>
        <HospitalChecks f={f} up={up} />
        <div className="field">PINを変更する場合のみ入力（数字4〜6桁）<input type="password" inputMode="numeric" pattern="[0-9]*" value={newPin} onChange={e => setNewPin(e.target.value)} placeholder="変更しない場合は空欄" /></div>
        <div className="toolbar"><div className="grow" /><button className="btn" onClick={onClose}>あとで</button><button className="btn primary" onClick={save}>保存</button></div>
      </div>
    </div>
  );
}
function StaffModal({ init, isSelf, lastAdmin, onSave, onClose, onDelete, hasHistory, onResetPin, onSetPin }) {
  const [f, setF] = useState(init);
  const up = (k, v) => setF(x => ({ ...x, [k]: v }));
  return (
    <div className="backdrop" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <h3>{init.id ? 'レジデントを編集' : 'レジデントを追加'}</h3>
        <div className="field">氏名<input type="text" value={f.name} onChange={e => up('name', e.target.value)} /></div>
        <div className="field">メール（任意）<input type="email" value={f.email || ''} onChange={e => up('email', e.target.value)} /></div>
        <HospitalChecks f={f} up={up} />
        <div className="checks" style={{ marginBottom: 10 }}>
          <label><input type="checkbox" checked={!!f.noDuty} onChange={e => up('noDuty', e.target.checked)} /> 当番対象外（指導医・管理者など）</label>
          <label><input type="checkbox" checked={!!f.extOnly} disabled={!!f.noDuty} onChange={e => up('extOnly', e.target.checked)} /> 外勤のみ（週末当番・平日オンコール・祝日当番には入らない）</label>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div className="field">在籍開始（年月）<input type="month" value={f.startYm || ''} onChange={e => up('startYm', e.target.value)} /></div>
          <div className="field">在籍終了（年月）<input type="month" value={f.endYm || ''} onChange={e => up('endYm', e.target.value)} /></div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div className="field">シフト外の開始<input type="month" value={f.leaveStartYm || ''} onChange={e => up('leaveStartYm', e.target.value)} /></div>
          <div className="field">シフト外の終了<input type="month" value={f.leaveEndYm || ''} onChange={e => up('leaveEndYm', e.target.value)} /></div>
        </div>
        <p className="muted" style={{ marginTop: -4 }}>勤務移動や出産などの期間です。このあいだは自動下書きの候補から外れ、勤務表では薄く「シフト外」と出ます。終了を空にすると、戻すまで外れます。期間を過ぎると自動で戻ります。</p>
        <div className="checks" style={{ marginBottom: 10 }}>
          <label><input type="checkbox" checked={f.role === 'admin'} disabled={lastAdmin && isSelf} onChange={e => up('role', e.target.checked ? 'admin' : 'staff')} /> 管理者</label>
          <label><input type="checkbox" checked={f.status !== 'active'} disabled={isSelf} onChange={e => up('status', e.target.checked ? 'inactive' : 'active')} /> 退職・非表示</label>
        </div>
        <div className="toolbar">
          {init.id && init.pinHash && <button className="btn sm" onClick={onResetPin}>PINをリセット</button>}
          {init.id && !isSelf && <button className="btn sm" onClick={onSetPin}>初期PINを設定</button>}
          {init.id && !isSelf && <button className="btn sm danger" onClick={onDelete}>この人を削除</button>}
          <div className="grow" />
          <button className="btn" onClick={onClose}>キャンセル</button>
          <button className="btn primary" onClick={() => onSave(f)}>保存</button>
        </div>
        {init.id && !isSelf && <p className="muted" style={{ marginTop: 6 }}>削除は登録ミス用です。一時的に外すときは「シフト外」の期間を使ってください。{hasHistory ? '退職のときは「退職・非表示」にすると、過去の当番は集計に残ります。' : 'まだ当番履歴はありません。'}</p>}
      </div>
    </div>
  );
}

/* ───────── 集計（年度） ───────── */
function StatsPanel({ months, staff, ym }) {
  const [fy, setFy] = useState(fiscalYearOf(ym));
  const counts = useMemo(() => countsFor(months, staff, fy), [months, staff, fy]);
  const people = staff.filter(s => fiscalMonths(fy).some(m => isStaffActiveIn(s, m)));
  const cols = [['w1', '週末①'], ['w2', '週末②'], ['h1', '祝日①'], ['h2', '祝日②'], ['sum1', '①合計'], ['sum2', '②合計'], ['sum12', '①＋②合計'], ['toban', '平日当番'], ['nakazawa', '中澤'], ['urakami', '浦上'], ['kinen', '記念'], ['tochoku', '当直']];
  const dutyKeys = ['w1', 'w2', 'h1', 'h2', 'sum1', 'sum2', 'sum12', 'toban'];
  const countOf = (sid, key) => {
    const c = counts[sid] || {};
    if (key === 'w1') return c.w1ss || 0;
    if (key === 'w2') return c.w2ss || 0;
    if (key === 'sum1') return (c.w1ss || 0) + (c.h1 || 0);
    if (key === 'sum2') return (c.w2ss || 0) + (c.h2 || 0);
    if (key === 'sum12') return (c.w1ss || 0) + (c.h1 || 0) + (c.w2ss || 0) + (c.h2 || 0);
    return c[key] || 0;
  };
  return (
    <div className="page">
      <div className="toolbar">
        <div className="monthnav">
          <button onClick={() => setFy(fy - 1)} aria-label="前年度">‹</button>
          <div className="ym">{fy}年度</div>
          <button onClick={() => setFy(fy + 1)} aria-label="次年度">›</button>
        </div>
        <span className="muted">{fy}年4月〜{fy + 1}年3月の回数（週末は土日で2回、祝日は1日1回。①合計は週末①＋祝日①、②合計は週末②＋祝日②、①＋②合計はその和）</span>
      </div>
      <table className="list">
        <thead><tr><th>氏名</th>{cols.map(([k, l]) => <th key={k} style={{ textAlign: 'right' }}>{l}</th>)}</tr></thead>
        <tbody>
          {people.map(s => <tr key={s.id}><td>{s.name}{isExtOnly(s) ? <span className="pill" style={{ marginLeft: 6 }}>外勤</span> : null}</td>{cols.map(([k]) => <td key={k} className="num">{isExtOnly(s) && dutyKeys.includes(k) ? '—' : countOf(s.id, k)}</td>)}</tr>)}
        </tbody>
      </table>
    </div>
  );
}

/* ───────── ログイン / ヘッダー ───────── */
function PinModal({ s, onDone, onClose }) {
  const setup = !s.pinHash;
  const [pin, setPin] = useState(''); const [pin2, setPin2] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const submit = async () => {
    setErr('');
    if (!PIN_RE.test(pin)) { setErr('数字4〜6桁で入力してください'); return; }
    if (setup && pin !== pin2) { setErr('確認用のPINが一致しません'); return; }
    setBusy(true);
    try {
      const h = await pinHash(s.id, pin);
      if (setup) { await staffCol().doc(s.id).update({ pinHash: h, pinSetAt: Date.now() }); onDone(); }
      else if (h === s.pinHash) onDone();
      else setErr('PINが違います。忘れた場合は管理者にリセットを依頼してください');
    } catch (e) { setErr(`エラー: ${e.message}`); }
    setBusy(false);
  };
  return (
    <div className="backdrop" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <h3>{s.name}{setup ? '　PINを設定' : '　PINを入力'}</h3>
        <p className="note">{setup ? '初回ログインです。本人だけが入力できるように、数字4〜6桁のPINを決めてください。次回からこのPINでログインします。' : '本人確認のため、設定したPINを入力してください。'}</p>
        <div className="field">PIN<input type="password" inputMode="numeric" pattern="[0-9]*" autoFocus value={pin} onChange={e => setPin(e.target.value)} onKeyDown={e => e.key === 'Enter' && !setup && submit()} /></div>
        {setup && <div className="field">PIN（確認）<input type="password" inputMode="numeric" pattern="[0-9]*" value={pin2} onChange={e => setPin2(e.target.value)} onKeyDown={e => e.key === 'Enter' && submit()} /></div>}
        {err && <div className="issue error" style={{ marginBottom: 8 }}>{err}</div>}
        <div className="toolbar"><div className="grow" /><button className="btn" onClick={onClose}>戻る</button><button className="btn primary" disabled={busy} onClick={submit}>{setup ? '設定してログイン' : 'ログイン'}</button></div>
      </div>
    </div>
  );
}
function LoginScreen({ staff, onLogin }) {
  const sorted = [...staff].filter(s => s.status === 'active').sort((a, b) => (a.role !== b.role) ? (a.role === 'admin' ? -1 : 1) : (a.colorIndex ?? 0) - (b.colorIndex ?? 0));
  const [sel, setSel] = useState(null);
  return (
    <div className="login">
      <div className="login-box">
        <h1>レジデント勤務表</h1>
        <p>{CONFIG.org.name} {CONFIG.org.dept}　自分の名前を選んでください</p>
        <div className="login-list">
          {sorted.map(s => (
            <button key={s.id} onClick={() => needsPin(s) ? setSel(s) : onLogin(s)}>
              <span style={{ display: 'grid', placeItems: 'center', width: 32, height: 32, borderRadius: 7, background: avColor(s), color: '#fff', fontWeight: 700 }}>{s.name.slice(0, 1)}</span>
              <span style={{ flex: 1 }}>{s.name}</span>
              {s.role === 'admin' && <span className="pill ok">管理者</span>}
            </button>
          ))}
          {!sorted.length && <div style={{ padding: 16 }} className="muted">レジデントが登録されていません（config.js の seedStaff を確認）</div>}
        </div>
        <p className="muted" style={{ marginTop: 10 }}>{RULES.requirePin === 'all' ? '名前を選ぶとPINの入力（初回は設定）画面が出ます。' : RULES.requirePin === 'admin' ? '管理者は名前を選んだあとPINを入力します（初回は設定）。' : ''}</p>
      </div>
      {sel && <PinModal s={sel} onClose={() => setSel(null)} onDone={() => { const u = sel; setSel(null); onLogin(u); }} />}
    </div>
  );
}
function Header({ user, isAdmin, onLogout }) {
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <div className="brand">レジデント勤務表<small>{CONFIG.org.name} {CONFIG.org.dept}</small></div>
        <div className="spacer" />
        <div className="userchip">
          <span className="avatar" style={{ background: avColor(user) }}>{user.name.slice(0, 1)}</span>
          <span>{user.name}</span>
          {isAdmin && <span className="tag">管理者</span>}
        </div>
        <button className="btn-ghost" onClick={onLogout}>ログアウト</button>
      </div>
    </header>
  );
}

/* ───────── App ───────── */
const TABS = [['my', 'マイ予定'], ['grid', '勤務表'], ['weekend', '週末当番'], ['weekday', '平日当番'], ['holiday', '祝日・連休'], ['stats', '集計'], ['staff', 'レジデント'], ['status', '提出状況']];
/* 初期レジデントは、サーバー上の rr_staff が本当に空のときだけ作る。
   届かなかった読み取りを空とみなすと、既存の設定を初期データで上書きしてしまう。 */
async function seedStaffIfServerEmpty() {
  const snap = await staffCol().get({ source: 'server' });
  if (snap.metadata?.fromCache) return;
  if (!snap.empty || !CONFIG.seedStaff?.length) return;
  const missing = [];
  for (const s of CONFIG.seedStaff) {
    const cur = await staffCol().doc(s.id).get({ source: 'server' });
    if (cur.metadata?.fromCache) return;
    if (!cur.exists) missing.push(s);
  }
  if (!missing.length) return;
  const batch = db.batch();
  const now = Date.now();
  missing.forEach(s => batch.set(staffCol().doc(s.id), { ...s, createdAt: now }));
  await batch.commit();
}

function App() {
  const [hydrated, setHydrated] = useState(false);
  const [staff, setStaff] = useState([]);
  const [months, setMonths] = useState({});
  const [user, setUser] = useState(null);
  const [tab, setTab] = useState('my');
  const today = new Date();
  const [ym, setYm] = useState(addMonths(ymOf(today.getFullYear(), today.getMonth()), 1));
  const { push, Host: ToastHost } = useToast();

  useEffect(() => {
    let unsubs = [];
    (async () => {
      try { await firebase.auth().signInAnonymously(); } catch (e) { console.warn('anonymous auth skipped:', e?.message); }
      try {
        await seedStaffIfServerEmpty();
      } catch (e) { console.error('seed failed', e); push('Firestore に接続できません。ルールと設定を確認してください', 'error'); }
      unsubs.push(staffCol().onSnapshot(snap => {
        const arr = []; snap.forEach(d => arr.push({ id: d.id, ...d.data() }));
        arr.sort((a, b) => (a.colorIndex ?? 0) - (b.colorIndex ?? 0));
        setStaff(arr); setHydrated(true);
        const saved = localStorage.getItem('rr_user');
        if (saved) { const s = arr.find(x => x.id === saved && x.status === 'active'); if (s) setUser(u => u || s); }
      }, e => { console.error(e); push('データの読み込みに失敗しました', 'error'); setHydrated(true); }));
      unsubs.push(monthsCol().onSnapshot(snap => {
        const o = {}; snap.forEach(d => { o[d.id] = d.data(); }); setMonths(o);
      }));
    })();
    return () => unsubs.forEach(u => u());
  }, []);

  const liveUser = user ? (staff.find(s => s.id === user.id) || user) : null;
  const isAdmin = liveUser?.role === 'admin';
  const gridIssues = useMemo(() => (liveUser ? validate(months, staff, [ym]) : []), [months, staff, ym, !!liveUser]);

  const actions = {
    toggleNg: async (k, sid) => {
      const y = ymOfKey(k), d = String(dayOfKey(k));
      await patchMonth(y, { ng: { [sid]: { [d]: isNg(months, k, sid) ? FV.delete() : true } }, wish: { [sid]: { [d]: FV.delete() } } });
    },
    toggleWish: async (k, sid) => {
      const y = ymOfKey(k), d = String(dayOfKey(k));
      await patchMonth(y, { wish: { [sid]: { [d]: isWish(months, k, sid) ? FV.delete() : true } }, ng: { [sid]: { [d]: FV.delete() } } });
    },
    setCell: async (k, sid, code) => {
      const y = ymOfKey(k), d = dayOfKey(k);
      const prev = getCode(months, k, sid);
      const cleared = !code && GAIRAI_DUTY.includes(prev) ? restoredDutyCode(months, k, sid) : code;
      let entries = [{ ym: y, sid, d, code: cleared }];
      // 1人枠の当番類は他の人から外す。祝日・連休・年末年始の②は複数人を残す
      const keepOthers = (code === 'w2' && allowsMultiW2(months, k)) || (code === 'h2' && allowsMultiH2());
      if (code && ['toban', 'w1', 'w2', 'h1', 'h2', 'nakazawa', 'kinen', 'urakami'].includes(code) && !keepOthers)
        entries = entries.concat(holdersOf(months, k, code, staff).filter(h => h !== sid).map(h => ({ ym: y, sid: h, d, code: restoredDutyCode(months, k, h) })));
      // 当直 → 翌日を自動で「明け」に（空欄のときだけ）／当直を外したら翌日の明けも外す
      const next = keyPlus(k, 1);
      if (code === 'tochoku' && !getCode(months, next, sid)) entries.push({ ym: ymOfKey(next), sid, d: dayOfKey(next), code: 'ake' });
      if (prev === 'tochoku' && code !== 'tochoku' && getCode(months, next, sid) === 'ake') entries.push({ ym: ymOfKey(next), sid, d: dayOfKey(next), code: null });
      await writeEntries(entries);
      await unlockEntries(entries);
    },
    setTeam: (sid, team) => patchMonth(ym, { teams: { [sid]: team || FV.delete() } }),
    setLeader: (sid, on) => patchMonth(ym, { leaders: { [sid]: on ? true : FV.delete() } }),
    copyTeams: async () => {
      const prev = months[addMonths(ym, -1)]?.teams || {};
      if (!Object.keys(prev).length) { push('前月にチーム設定がありません', 'warn'); return; }
      await patchMonth(ym, { teams: prev, leaders: months[addMonths(ym, -1)]?.leaders || {} }); push('前月のチームをコピーしました', 'success');
    },
    setConfirmed: async (v) => {
      await patchMonth(ym, { confirmed: v, confirmedAt: Date.now() });
      push(v ? `${fmtYm(ym)} を確定しました` : '確定を解除しました', v ? 'success' : 'info');
      if (v) { try { await actions.syncCalendar(); } catch (e) { push(`カレンダー同期は失敗しました（${e.message}）。「カレンダー同期」ボタンで再実行できます`, 'warn'); } }   // 確定と同時に共有カレンダーへ
    },
    draftMonth: async () => {
      const { entries, skipped } = draftMonth(months, staff, ym);
      await writeEntries(entries);
      await unlockEntries(entries);
      const made = entries.filter(e => e.code).length;
      push(made ? `平日当番・外勤を下書きしました（${made} 件）` : '入れ直す下書きはありません', made ? 'success' : 'info');
      skipped.forEach(s => push(s, 'warn'));
    },
    syncCalendar: async () => {
      const r = await syncMonthToCalendar(ym, months, staff);
      push(`カレンダー同期: 作成 ${r.created} / 更新 ${r.updated} / 削除 ${r.deleted}${r.errors.length ? ` / 失敗 ${r.errors.length}` : ''}`, r.errors.length ? 'warn' : 'success');
      r.errors.slice(0, 3).forEach(e => push(`${e.date}: ${e.error}`, 'error'));
    },
  };

  if (!hydrated) return <div className="login"><div className="muted">読み込み中…</div></div>;
  if (!liveUser) return <Fragment><ToastHost /><LoginScreen staff={staff} onLogin={s => { localStorage.setItem('rr_user', s.id); setUser(s); }} /></Fragment>;

  const common = { ym, setYm, months, staff, user: liveUser, isAdmin, push };
  return (
    <Fragment>
      <ToastHost />
      <Header user={liveUser} isAdmin={isAdmin} onLogout={() => { localStorage.removeItem('rr_user'); setUser(null); }} />
      <nav className="tabs">{TABS.filter(([id]) => id !== 'status' || isAdmin).map(([id, l]) => <button key={id} className={`tab ${tab === id ? 'active' : ''}`} onClick={() => setTab(id)}>{l}</button>)}</nav>
      {tab === 'my' && <MyPanel {...common} actions={actions} />}
      {tab === 'grid' && <GridView {...common} issues={gridIssues} actions={actions} />}
      {tab === 'weekend' && <WeekendPanel {...common} />}
      {tab === 'weekday' && <WeekdayPanel {...common} />}
      {tab === 'holiday' && <HolidayPanel {...common} />}
      {tab === 'stats' && <StatsPanel {...common} />}
      {tab === 'staff' && <StaffPanel {...common} />}
      {tab === 'status' && isAdmin && <StatusPanel {...common} />}
    </Fragment>
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(<App />);
