/* 넌센스 퀴즈(/nonsense/) 검증기 — 2026-12-20
 *
 * 왜: 은행 304개를 300칸으로 끊어 열 칸씩 걸으니 30일에 딱 떨어져, 같은 열 문제가 늘 한 묶음·같은 차례로만
 *   되풀이됐고 네 문제는 오늘의 도전에 영영 나오지 않았다. 121일째(2026-12-21)부터 바퀴마다 다시 섞는다.
 *   하네스는 verify_saja.js 의 것을 물려받았다(인라인 스크립트를 DOM 스텁 위에서 vm 으로 구동).
 *
 * 계약: 은행 무결성 · 한 판 10문항·보기 4·정답 1 · 120일째까지의 판 동결(지문 대조) ·
 *   한 해 안에 은행 전체 출제 · 같은 열 문제 묶음이 되풀이되지 않음 · 같은 문제 간격 26~34일 ·
 *   같은 날 = 같은 판 · 판을 짜는 데 난수 0 · 본문이 말하는 간격이 실측과 같음
 *
 * ★못 보는 것: 레이아웃·색은 안 본다. 문제가 재미있는지·해설이 맞는지는 사람이 읽어 판단한다.
 *
 * 사용법: node tools/verify_nonsense.js [--html <경로>] [--selftest] [--list-mutations] [--mutate <이름>]
 * 종료코드: 0 = 전부 PASS · 1 = 하나라도 FAIL · 2 = 판정 불가(대상을 못 읽음·주입 실패 — 탐지 아님)
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const ARGV = process.argv.slice(2);
const has = f => ARGV.includes(f);
const valOf = (f, d) => { const i = ARGV.indexOf(f); return i >= 0 && ARGV[i + 1] ? ARGV[i + 1] : d; };
const ROOT = path.resolve(__dirname, '..');
const HTML = path.resolve(valOf('--html', path.join(ROOT, 'nonsense', 'index.html')));

let pass = 0, fail = 0, indetMsg = null;
const lines = [];
const failedNames = [];
function ok(name, cond, extra){
  if (cond) { pass++; lines.push('  ✓ ' + name + (extra ? ' — ' + extra : '')); }
  else { fail++; failedNames.push(name); lines.push('  ✗ ' + name + (extra ? ' — ' + extra : '')); }
  return !!cond;
}
function indet(msg){ indetMsg = msg; }

/* ───────────────────────── DOM 스텁 ─────────────────────────
   ★충실도 규칙: textContent·innerHTML 을 쓰면 자식이 사라진다(실제 DOM 계약). */
function makeEl(id, doc, tag){
  const el = {
    id: id || '', tagName: String(tag || 'div').toUpperCase(), children: [], parent: null,
    dataset: {}, style: {}, _classes: new Set(), _attrs: {}, _on: {}, _text: '', _html: '',
    hidden: false, disabled: false, value: '', scrollIntoView(){},
  };
  el.classList = {
    add: c => el._classes.add(c), remove: c => el._classes.delete(c),
    contains: c => el._classes.has(c),
    toggle: (c, on) => { if (on === undefined) el._classes.has(c) ? el._classes.delete(c) : el._classes.add(c);
                         else if (on) el._classes.add(c); else el._classes.delete(c); }
  };
  el.setAttribute = (k, v) => { el._attrs[k] = String(v); };
  el.getAttribute = k => (k in el._attrs ? el._attrs[k] : null);
  el.removeAttribute = k => { delete el._attrs[k]; };
  el.hasAttribute = k => k in el._attrs;
  el.addEventListener = (t, fn) => { (el._on[t] = el._on[t] || []).push(fn); };
  el.removeEventListener = t => { delete el._on[t]; };
  el.appendChild = c => { el.children.push(c); c.parent = el; return c; };
  el.append = (...cs) => { for (const c of cs) el.appendChild(c); };
  el.remove = () => { if (el.parent) el.parent.children = el.parent.children.filter(x => x !== el); };
  el._descend = () => { const out = []; (function walk(n){ for (const c of n.children){ out.push(c); walk(c); } })(el); return out; };
  el.querySelectorAll = sel => el._descend().filter(c => matchesSel(c, sel));
  el.querySelector = sel => el.querySelectorAll(sel)[0] || null;
  el.closest = sel => { let n = el; while (n){ if (matchesSel(n, sel)) return n; n = n.parent; } return null; };
  el.matches = sel => matchesSel(el, sel);
  el.focus = () => { doc.activeElement = el; };
  el.blur = () => {};
  el.getBoundingClientRect = () => ({ width: 40, height: 40, top: 0, left: 0, right: 40, bottom: 40 });
  el.dispatch = (type, ev) => {
    const fns = (el._on[type] || []).slice();
    const on = el['on' + type];
    if (typeof on === 'function') fns.push(on);
    const e = Object.assign({ type, target: el, currentTarget: el, timeStamp: 1000,
                              preventDefault(){}, stopPropagation(){} }, ev || {});
    for (const fn of fns) fn(e);
    return fns.length;
  };
  Object.defineProperty(el, 'textContent', {
    get(){ return el._text; }, set(v){ el._text = String(v); el.children.length = 0; }
  });
  Object.defineProperty(el, 'innerHTML', {
    get(){ return el._html; }, set(v){ el._html = String(v); if (v === '') el.children.length = 0; }
  });
  Object.defineProperty(el, 'className', {
    get(){ return [...el._classes].join(' '); },
    set(v){ el._classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
  });
  return el;
}
function matchesSel(el, sel){
  if (!sel) return false;
  for (const part of String(sel).split(',')){
    const s = part.trim();
    if (!s) continue;
    if (s === el.tagName.toLowerCase()) return true;
    if (s === '[data-i18n]' && el.dataset.i18n !== undefined) return true;
    if (s.startsWith('.') && el._classes.has(s.slice(1))) return true;
    if (s.startsWith('#') && el.id === s.slice(1)) return true;
  }
  return false;
}
function makeStore(seed){
  const m = new Map(Object.entries(seed || {}));
  return {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: k => { m.delete(k); },
    clear: () => m.clear(),
    _dump: () => Object.fromEntries(m)
  };
}

/* 제품 인라인 스크립트 떼어 오기 — 관측 창구를 여는 인라인 <script> 가 본체다 */
function inlineScript(raw){
  const re = /<script([^>]*)>([\s\S]*?)<\/script>/g;
  let m, best = null;
  while ((m = re.exec(raw))){
    if (/\bsrc=/.test(m[1])) continue;
    if (!/window\.__nq/.test(m[2])) continue;
    if (!best || m[2].length > best.length) best = m[2];
  }
  return best;
}

function boot(src, opts){
  opts = opts || {};
  const localStorage = opts.store || makeStore(opts.seedStore);
  const els = new Map();
  const doc = {
    documentElement: null, body: null, activeElement: null, hidden: false, title: '',
    getElementById: id => { if (!els.has(id)) els.set(id, makeEl(id, doc)); return els.get(id); },
    querySelectorAll: sel => [...els.values()].filter(e => matchesSel(e, sel))
      .concat([...els.values()].flatMap(e => e._descend().filter(c => matchesSel(c, sel)))),
    querySelector: sel => doc.querySelectorAll(sel)[0] || null,
    createElement: t => makeEl('new_' + t, doc, t),
    createDocumentFragment: () => makeEl('frag', doc, 'fragment'),
    addEventListener: (t, fn) => { (doc._on = doc._on || {})[t] = fn; },
    removeEventListener: () => {}
  };
  doc.documentElement = makeEl('html', doc);
  doc.body = makeEl('body', doc, 'body');

  let wall = opts.wall || Date.UTC(2026, 8, 15, 3, 0, 0);   /* 기본 = 2026-09-15 12:00 KST */
  const RealDate = Date;
  class DateStub extends RealDate {
    constructor(...a){ if (a.length === 0) super(wall); else super(...a); }
    static now(){ return wall; }
  }
  let rngCalls = 0;
  const baseRandom = () => { rngCalls++; return 0.4242424242; };
  const timers = [];
  const sandbox = {
    document: doc, localStorage, Date: DateStub, Math: Object.create(Math),
    console: { log(){}, warn(){}, error(){} },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
    requestAnimationFrame: fn => { timers.push({ fn, ms: 16 }); return timers.length; },
    cancelAnimationFrame: () => {},
    navigator: { language: 'ko-KR', clipboard: { writeText: () => Promise.resolve() }, share: undefined },
    matchMedia: () => ({ matches: false, addEventListener(){}, removeEventListener(){} }),
    performance: { now: () => 1000 },
    location: { href: 'https://hanpango.com/nonsense/', pathname: '/nonsense/' },
    addEventListener(){}, removeEventListener(){},
    HTMLElement: function(){}, KeyboardEvent: function(){}, PointerEvent: function(){},
    fetch: () => Promise.reject(new Error('no network in harness'))
  };
  sandbox.Math.random = baseRandom;
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  let err = null;
  try { vm.createContext(sandbox); new vm.Script(src, { filename: 'nonsense.js' }).runInContext(sandbox); }
  catch (e) { err = e; }
  return {
    sandbox, doc, localStorage, err, timers,
    nq: sandbox.__nq,
    rngCalls: () => rngCalls,
    setWall: ms => { wall = ms; }
  };
}

/* ───────────────────────── 검사 본문 ───────────────────────── */
/* 0~120일째 문제 id 차례의 지문 — 고치기 전 배포본에서 뽑았다(지난 날짜 동결) */
const FROZEN = '076a342a8044ef75';
const FIRST = 121;                       /* 새 에폭의 첫날 = 2026-12-21 */

function run(htmlPath){
  let raw;
  try { raw = fs.readFileSync(htmlPath, 'utf8'); }
  catch (_) { indet(`제품을 읽지 못했다: ${htmlPath}`); return; }
  const src = inlineScript(raw);
  if (!src) { indet('window.__nq 를 여는 인라인 스크립트를 못 찾았다'); return; }
  const H = boot(src);
  if (H.err) { indet('제품 스크립트가 하네스에서 실행되지 않았다: ' + H.err.message); return; }
  const S = H.nq;
  if (!S || typeof S.dailyIds !== 'function' || typeof S.round !== 'function') { indet('관측 창구 window.__nq.dailyIds/round 가 없다'); return; }
  const C = S.const(), bank = S.bank();

  const bad = [], ids = new Set(), qs = new Set(), as = new Set();
  for (const it of bank){
    if (!it.q || !it.a || !it.e || !Array.isArray(it.d) || it.d.length !== 3) bad.push(it.id + ' 칸');
    if (new Set([it.a, ...it.d]).size !== 4) bad.push(it.id + ' 보기중복');
    if (ids.has(it.id)) bad.push(it.id + ' id중복'); ids.add(it.id);
    if (qs.has(it.q)) bad.push(it.id + ' 문제중복'); qs.add(it.q);
    if (as.has(it.a)) bad.push(it.id + ' 정답중복'); as.add(it.a);
    if (!C.CATS.includes(it.c)) bad.push(it.id + ' 범주');
  }
  ok('은행 무결성(칸·보기·id·문제·정답 중복 없음)', !bad.length, bad.length ? bad.slice(0, 4).join(', ') : `${bank.length}개`);
  const sch = S.schedule();
  ok('마지막 에폭이 은행 전체를 쓴다', sch[sch.length - 1].cycle === bank.length && C.CYCLE === bank.length, `cycle=${sch[sch.length - 1].cycle} · 은행 ${bank.length}`);

  const crypto = require('node:crypto');
  const past = []; for (let n = 0; n < FIRST; n++) past.push(S.dailyIds(n).join());
  const h = crypto.createHash('sha256').update(past.join('|')).digest('hex').slice(0, 16);
  ok('120일째까지의 판은 바뀌지 않는다', h === FROZEN, h);

  /* 새 에폭 세 해 — 묶음·출제 범위·간격을 실제로 센다 */
  const days = []; for (let n = FIRST; n < FIRST + 1095; n++) days.push(S.dailyIds(n));
  ok('한 판은 서로 다른 10문항이다', days.every(d => d.length === 10 && new Set(d).size === 10));
  const year = new Set(days.slice(0, 365).flat());
  ok('한 해 안에 은행의 모든 문제가 나온다', year.size === bank.length, `${year.size}/${bank.length}`);
  const sets = new Set(days.map(d => d.slice().sort().join()));
  ok('같은 열 문제 묶음이 되풀이되지 않는다', sets.size === days.length, `${days.length}일에 묶음 ${sets.size}가지`);
  const last = new Map(); let lo = 1e9, hi = 0;
  for (let n = FIRST - 60; n < FIRST + 1095; n++) for (const id of S.dailyIds(n)){
    if (n >= FIRST && last.has(id)){ const g = n - last.get(id); if (g < lo) lo = g; if (g > hi) hi = g; }
    last.set(id, n);
  }
  ok('같은 문제의 간격이 26~34일이다', lo >= 26 && hi <= 34, `${lo}~${hi}일`);
  ok('본문이 말하는 간격이 실측과 같다', raw.includes(`${lo}일에서 ${hi}일 뒤`) && raw.includes(`returns ${lo} to ${hi} days later`) && raw.split(`최소 ${lo}일`).length === 3);

  /* 보기 계약·결정론·난수 */
  const keyOf = t => 'hanpango-daily-nonsense-' + new Date(Date.UTC(2026, 7, 22) + t * 86400000).toISOString().slice(0, 10);
  const before = H.rngCalls(); const optBad = [];
  for (let n = FIRST; n < FIRST + 60; n++){
    const a = S.round('daily', keyOf(n), n), b = S.round('daily', keyOf(n), n);
    if (JSON.stringify(a) !== JSON.stringify(b)) optBad.push(n + ' 판이 갈림');
    for (const q of a) if (q.opts.length !== 4 || q.opts.filter(o => o.ok).length !== 1 || !q.opts[q.ansIdx].ok) optBad.push(n + ' ' + q.id);
  }
  ok('보기 넷·정답 하나이고 같은 날은 같은 판이다', !optBad.length, optBad.slice(0, 3).join(', '));
  ok('판을 짜는 데 난수를 당기지 않는다', H.rngCalls() === before, `호출 ${H.rngCalls() - before}회`);

  /* 갈래 고르기 · 틀린 문제 넣고 다시 */
  const catBad = [], byId = new Map(bank.map(x => [x.id, x]));
  for (const c of ['pun', 'riddle', 'situation', 'common']) for (let k = 0; k < 40; k++){
    const seen = bank.filter(x => x.c === c).slice(0, 50).map(x => x.id);
    const must = bank.filter(x => x.c !== c).slice(k, k + (k % 11)).map(x => x.id);
    const a = S.round('free', 'cat' + k, 0, seen, c).map(q => q.id), b = S.round('free', 'cat' + k, 0, seen, c, must).map(q => q.id);
    if (a.length !== 10 || new Set(a).size !== 10 || a.some(id => byId.get(id).c !== c)) catBad.push(c + k + ' 갈래');
    if (b.length !== 10 || new Set(b).size !== 10 || must.some(id => !b.includes(id)) || b.some(id => byId.get(id).c !== c && !must.includes(id))) catBad.push(c + k + ' 다시');
  }
  ok('갈래를 고르면 그 갈래만, 틀린 문제는 빠짐없이 다시 나온다', !catBad.length, catBad.slice(0, 3).join(', '));

  /* 길이만 보고 답을 고를 수 있으면 안 된다 — 가장 긴 보기를 골라 맞는 비율(동률은 나눠 셈) */
  const len = t => [...t.replace(/\s/g, '')].length, tell = {};
  for (const c of ['pun', 'riddle', 'situation', 'common']){
    const L = bank.filter(x => x.c === c); let hit = 0;
    for (const x of L){ const o = x.d.map(len), m = Math.max(...o, len(x.a)); if (len(x.a) === m) hit += 1 / (1 + o.filter(v => v === m).length); }
    tell[c] = Math.round(hit / L.length * 100);
  }
  ok('가장 긴 보기만 골라서는 열에 넷도 못 맞힌다', Object.values(tell).every(v => v < 40), JSON.stringify(tell));
}

/* ───────────────────────── 자기시험(탐지력) ───────────────────────── */
const MUTATIONS = [
  { name: 'no-shuffle', why: '바퀴마다 섞는 일을 멈춘다', catches: '같은 열 문제 묶음이 되풀이되지 않는다',
    apply: s => s.replace('if (lap <= 0) return all;', 'return all;') },
  { name: 'old-cycle', why: '예전처럼 300칸 고정 순환으로 되돌린다', catches: '같은 열 문제 묶음이 되풀이되지 않는다',
    apply: s => s.replace(', {fromDay:121, cycle:304, window:38, origin:120}', '') },
  { name: 'drop-four', why: '새 에폭이 300개만 쓴다', catches: '한 해 안에 은행의 모든 문제가 나온다',
    apply: s => s.replace('cycle:304, window:38', 'cycle:300, window:30') },
  { name: 'past-epoch', why: '새 에폭을 지난 날짜부터 적용한다', catches: '120일째까지의 판은 바뀌지 않는다',
    apply: s => s.replace('{fromDay:121, cycle:304', '{fromDay:60, cycle:304').replace('origin:120}', 'origin:50}') },
  { name: 'wide-window', why: '묶음 없이 은행 전체를 섞어 어제 문제가 오늘 또 나올 수 있게 한다', catches: '같은 문제의 간격이 26~34일이다',
    apply: s => s.replace('window:38', 'window:304') },
  { name: 'rng-in-round', why: '차례를 섞을 때 날짜가 아닌 난수를 쓴다', catches: '판을 짜는 데 난수를 당기지 않는다',
    apply: s => s.replace("const rng = mulberry32(hashStr(ORDER_SEED + '#lap' + lap)), out = [];", 'const rng = Math.random, out = [];') },
  { name: 'stale-copy', why: '본문의 간격 숫자를 옛 값으로 되돌린다', catches: '본문이 말하는 간격이 실측과 같다',
    apply: s => s.replace('26일에서 34일 뒤', '30일 뒤') },
  { name: 'two-answers', why: '보기 넷 가운데 정답을 둘로 만든다', catches: '보기 넷·정답 하나이고 같은 날은 같은 판이다',
    apply: s => s.replace('ok: p === 0 }))', 'ok: p < 2 }))') },
  { name: 'cat-ignored', why: '고른 갈래를 무시하고 전체에서 뽑는다', catches: '갈래를 고르면 그 갈래만, 틀린 문제는 빠짐없이 다시 나온다',
    apply: s => s.replace('(!cat || BANK[i].c === cat)', 'true') },
  { name: 'long-answer', why: '오답을 짧게 줄여 긴 보기가 답이게 한다', catches: '가장 긴 보기만 골라서는 열에 넷도 못 맞힌다',
    apply: s => s.replace(/(\{id:'s\d+'.*?,d:\[)'[^']*','[^']*','[^']*'\]/g, "$1'가','나','다']") },
];

function selftest(){
  let raw;
  try { raw = fs.readFileSync(HTML, 'utf8'); }
  catch (_) { console.log('★판정 불가 — 제품이 아직 없어 자기시험을 세울 수 없다'); return 2; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nonsense-selftest-'));
  let mism = 0, inject = 0;
  console.log('넌센스 검증기 자기시험 — 뮤테이션 ' + MUTATIONS.length + '종');
  for (const mu of MUTATIONS){
    const mutated = mu.apply(raw);
    if (mutated === raw){ inject++; console.log(`  ★주입 실패  ${mu.name} — 앵커를 못 찾았다`); continue; }
    const p = path.join(dir, mu.name + '.html');
    fs.writeFileSync(p, mutated);
    const r = spawnSync(process.execPath, [__filename, '--html', p], { encoding: 'utf8' });
    const caught = r.status === 1 && r.stdout.includes('✗ ' + mu.catches);
    if (caught) console.log(`  ✓ ${mu.name} — ${mu.why} → 「${mu.catches}」가 잡았다`);
    else { mism++; console.log(`  ✗ ${mu.name} — ${mu.why} → 기대한 규칙이 안 잡았다(rc=${r.status})`); }
  }
  console.log(`\n결과: 어긋남 ${mism} · 주입실패 ${inject}`);
  return inject ? 2 : (mism ? 1 : 0);
}

/* ───────────────────────── 진입 ───────────────────────── */
if (has('--list-mutations')){
  for (const m of MUTATIONS) console.log(`${m.name}\t${m.why}\t→ ${m.catches}`);
  process.exit(0);
}
if (has('--selftest')) process.exit(selftest());
if (has('--mutate')){
  const name = valOf('--mutate', '');
  const mu = MUTATIONS.find(m => m.name === name);
  if (!mu){ console.log('그런 뮤테이션이 없다: ' + name); process.exit(2); }
  const raw = fs.readFileSync(HTML, 'utf8');
  const out = mu.apply(raw);
  if (out === raw){ console.log('주입 실패 — 앵커를 못 찾았다'); process.exit(2); }
  const p = path.join(os.tmpdir(), 'nonsense-mutant.html');
  fs.writeFileSync(p, out);
  console.log(p);
  process.exit(0);
}

console.log('넌센스 퀴즈 검증기 — ' + path.relative(ROOT, HTML));
run(HTML);
for (const l of lines) console.log(l);
if (indetMsg){
  console.log('\n★판정 불가 — ' + indetMsg);
  process.exit(2);
}
console.log(`\n결과: 통과 ${pass} · 미달 ${fail}`);
process.exit(fail ? 1 : 0);
