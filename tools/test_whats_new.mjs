// 新機能のお知らせ（whats-new.js）と使い方（guide.js）のテスト。
// 機能を足して版を上げたのに、お知らせ・使い方を書き忘れることを防ぐ。
// 実行: node tools/test_whats_new.mjs
//
// 決まり：機能を足した・変えたときは、版の2つ目の数字を上げ（1.101.0 → 1.102.0）、お知らせを1件足す。
// 直しだけのときは3つ目の数字を上げる（1.101.0 → 1.101.1）。お知らせは要らない。
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { WHATS_NEW } = require('../whats-new.js');
const { GUIDE } = require('../guide.js');
const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.log(`FAIL ${name}\n     ${e.message}`); process.exitCode = 1; }
}
const num = v => v.split('.').map(Number);
const cmp = (a, b) => { const x = num(a), y = num(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };
const TABS = ['generate', 'suggest', 'screening', 'chat', 'settings'];

test('機能を足した版（2つ目の数字）には、お知らせがある', () => {
  const [maj, min] = num(manifest.version);
  const newest = WHATS_NEW[0];
  assert.ok(newest, 'お知らせが1件もない');
  const [nmaj, nmin] = num(newest.version);
  assert.ok(nmaj === maj && nmin === min,
    `manifest の版 ${manifest.version} に対するお知らせがない（いちばん新しいお知らせは ${newest.version}）。`
    + 'whats-new.js の先頭に足すか、直しだけなら3つ目の数字を上げる');
});

test('お知らせは新しい順で、manifest より新しい版のものは無い', () => {
  for (let i = 1; i < WHATS_NEW.length; i++) assert.ok(cmp(WHATS_NEW[i - 1].version, WHATS_NEW[i].version) >= 0, `${WHATS_NEW[i].id} の順番`);
  WHATS_NEW.forEach(n => assert.ok(cmp(n.version, manifest.version) <= 0, `${n.id} の版 ${n.version} が manifest より新しい`));
});

test('お知らせに必要なことが書いてあり、id は重ならない', () => {
  const ids = new Set();
  WHATS_NEW.forEach(n => {
    for (const k of ['id', 'version', 'date', 'title', 'summary']) assert.ok(n[k], `${n.id || '?'} に ${k} が無い`);
    assert.ok(Array.isArray(n.points) && n.points.length, `${n.id} に points（できるようになったこと）が無い`);
    assert.ok(!ids.has(n.id), `id ${n.id} が重なっている`);
    ids.add(n.id);
    if (n.tab) assert.ok(TABS.includes(n.tab), `${n.id} の tab ${n.tab} が無いタブ`);
    if (n.guide) assert.ok(GUIDE.some(g => g.id === n.guide), `${n.id} の guide ${n.guide} が guide.js に無い`);
  });
});

test('使い方は、すべてのタブについて書いてある', () => {
  TABS.forEach(t => {
    const g = GUIDE.find(x => x.id === t);
    assert.ok(g, `使い方に ${t} が無い`);
    assert.ok(g.title && g.what?.length && g.steps?.length, `使い方 ${t} に できること・使い方 が無い`);
  });
});

test('popup.html が whats-new.js・guide.js を popup.js より先に読み込む', () => {
  const html = readFileSync(new URL('../popup.html', import.meta.url), 'utf8');
  const at = f => html.indexOf(`<script src="${f}">`);
  assert.ok(at('whats-new.js') >= 0 && at('guide.js') >= 0 && at('popup.js') > at('whats-new.js') && at('popup.js') > at('guide.js'));
});

console.log(`\n${passed} 件 OK`);
