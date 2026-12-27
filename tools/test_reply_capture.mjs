// 返信の自動記録（reply-capture/）のテスト。
// 実行: node tools/test_reply_capture.mjs
//
// 決めごと（reply-capture/core.js）に加えて、今のスカウトの記録に影響しないことを確かめる。
// - 画面に入れる処理は、同じ拡張のものどうしで名前を共有する。名前が重なると、今の処理が動かなくなるので止める
// - 裏側（background.js）も同じ。メッセージ・保存・アラームの名前も重ならないこと
// - 今の画面に入れる処理（content_scripts の今の2つ）は変えないこと
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const core = require('../reply-capture/core.js');

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.log(`FAIL ${name}\n     ${e.message}`); process.exitCode = 1; }
}

const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const manifest = JSON.parse(read('manifest.json'));

// いちばん外に置いた名前（function・const・let・var・class）
function topLevelNames(src) {
  const names = new Set();
  for (const line of src.split('\n')) {
    const m = line.match(/^(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)|^(?:const|let|var|class)\s+([A-Za-z_$][\w$]*)/);
    if (m) names.add(m[1] || m[2]);
  }
  return names;
}

const SAMPLE = {
  media: 'bizreach', name: '見本 太郎', age: '40', scoutSentAt: '2026/12/20 10:00', scoutTitle: '件名の見本',
  firstReplyKind: 'メッセージ', firstReplyAt: '2026/12/22 09:00', candidateKinds: ['メッセージ'], candidateId: 'BU00000001',
  paneFound: true, historySummary: ['見本'],
};

test('読めた返信は自動で送る', () => {
  assert.deepEqual(core.rcAutoDecision(SAMPLE), { ok: true, reason: '' });
});

test('読めないもの・辞退だけのものは自動では送らない', () => {
  assert.equal(core.rcAutoDecision({ ...SAMPLE, age: '' }).ok, false);
  assert.equal(core.rcAutoDecision({ ...SAMPLE, scoutSentAt: '' }).ok, false);
  assert.equal(core.rcAutoDecision({ ...SAMPLE, firstReplyAt: '' }).ok, false);
  assert.equal(core.rcAutoDecision({ ...SAMPLE, paneFound: false }).ok, false);
  assert.equal(core.rcAutoDecision({ ...SAMPLE, media: 'rds', rowFound: false }).ok, false);
  assert.equal(core.rcAutoDecision({ ...SAMPLE, candidateKinds: ['辞退'] }).reason, '返信が辞退だけ');
  assert.equal(core.rcAutoDecision({ ...SAMPLE, candidateKinds: ['辞退', '面談申込'] }).ok, true);
  assert.equal(core.rcAutoDecision(null).ok, false);
});

test('送るときは確認用の項目を外す', () => {
  const s = core.rcStripForSend({ ...SAMPLE, rowFound: true, templateHint: 'x' });
  assert.equal('historySummary' in s, false);
  assert.equal('paneFound' in s, false);
  assert.equal('rowFound' in s, false);
  assert.equal('templateHint' in s, false);
  assert.equal(s.candidateId, 'BU00000001');
});

test('受け付けの表の行は、スカウト統計の Web アプリが入れる形と同じ', () => {
  const row = core.rcQueueRow(core.rcStripForSend(SAMPLE));
  assert.deepEqual(Object.keys(row).sort(),
    ['age', 'candidate_id', 'first_reply_at', 'first_reply_kind', 'media', 'name', 'payload', 'scout_sent_at', 'status', 'subject'].sort());
  assert.equal(row.status, '未処理');
  assert.equal(row.subject, '件名の見本');
  assert.equal(JSON.parse(row.payload).name, '見本 太郎');
  assert.equal(core.rcQueueRow({ name: 'あ'.repeat(600) }).name.length, 500);
});

test('同じ人は氏名の空白が違っても同じ鍵になる', () => {
  assert.equal(core.rcCaptureKey(SAMPLE), core.rcCaptureKey({ ...SAMPLE, name: '見本　太郎' }));
  assert.notEqual(core.rcCaptureKey(SAMPLE), core.rcCaptureKey({ ...SAMPLE, firstReplyAt: '2026/12/23 09:00' }));
});

test('自動のものは、送り済み・貯めてある分と同じなら足さない。ボタンのものは足す', () => {
  const now = Date.UTC(2026, 11, 28);
  const auto = { ...SAMPLE, via: 'auto' };
  const first = core.rcAddToQueue([], {}, auto, now);
  assert.equal(first.added, true);
  assert.equal(core.rcAddToQueue(first.queue, {}, auto, now + 1).duplicate, true);
  const sent = { [core.rcCaptureKey(auto)]: now };
  assert.equal(core.rcAddToQueue([], sent, auto, now + 1).duplicate, true);
  assert.equal(core.rcAddToQueue(first.queue, sent, { ...SAMPLE, via: 'button' }, now + 2).added, true);
});

test('貯める数には上限があり、古いものから捨てる', () => {
  let q = [];
  for (let i = 0; i < core.RC_QUEUE_MAX + 5; i++) q = core.rcAddToQueue(q, {}, { ...SAMPLE, firstReplyAt: String(i), via: 'auto' }, i).queue;
  assert.equal(q.length, core.RC_QUEUE_MAX);
  assert.equal(q[0].capture.firstReplyAt, '5');
});

test('送った記録は60日で捨てる', () => {
  const now = Date.UTC(2026, 11, 28);
  const day = 24 * 3600 * 1000;
  assert.deepEqual(core.rcPruneSent({ a: now - 10 * day, b: now - 61 * day, c: 'x' }, now), { a: now - 10 * day });
});

test('入らない形の返事は捨て、権限・一時的な障害は送り直す', () => {
  assert.equal(core.rcFailureAction(400), 'drop');
  assert.equal(core.rcFailureAction(401), 'retry');
  assert.equal(core.rcFailureAction(403), 'retry');
  assert.equal(core.rcFailureAction(500), 'retry');
});

test('今の画面に入れる処理（content_scripts の今の2つ）は変えていない', () => {
  const cs = manifest.content_scripts;
  assert.deepEqual(cs[0].js, ['linkedin-profile.js', 'profile-features.js', 'content.js']);
  assert.equal(cs[0].all_frames, undefined);
  assert.deepEqual(cs[1].js, ['net-hook.js']);
  assert.equal(cs[1].world, 'MAIN');
  const ours = cs.filter(c => c.js.some(f => f.startsWith('reply-capture/')));
  assert.equal(ours.length, 1, '返信の記録は別のまとまりにする');
  assert.ok(ours[0].js.every(f => f.startsWith('reply-capture/')), '返信の記録のまとまりに、今のファイルを混ぜない');
});

test('返信の記録は、今と同じ媒体の画面にだけ入る（権限を増やさない）', () => {
  const existing = new Set([...manifest.content_scripts[0].matches, ...manifest.host_permissions]);
  const ours = manifest.content_scripts.find(c => c.js.includes('reply-capture/auto.js'));
  ours.matches.forEach(m => assert.ok(existing.has(m), `${m} は今の拡張に無い`));
});

test('画面に入れる処理どうしで名前が重ならない', () => {
  const ours = manifest.content_scripts.find(c => c.js.includes('reply-capture/auto.js')).js;
  const theirs = manifest.content_scripts.filter(c => !c.js.includes('reply-capture/auto.js') && c.world !== 'MAIN').flatMap(c => c.js);
  const taken = new Map();
  theirs.forEach(f => topLevelNames(read(f)).forEach(n => taken.set(n, f)));
  const seen = new Map();
  ours.forEach(f => topLevelNames(read(f)).forEach(n => {
    assert.ok(!taken.has(n), `${f} の ${n} が ${taken.get(n)} と重なる`);
    assert.ok(!seen.has(n), `${f} の ${n} が ${seen.get(n)} と重なる`);
    seen.set(n, f);
  }));
});

test('裏側の処理どうしで名前が重ならない', () => {
  const bg = read('background.js');
  const imported = [...bg.matchAll(/importScripts\(([^)]*)\)/g)]
    .flatMap(m => [...m[1].matchAll(/'([^']+)'/g)].map(x => x[1]))
    .filter(f => !f.startsWith('reply-capture/'));
  const taken = new Map();
  ['background.js', ...imported].forEach(f => topLevelNames(read(f)).forEach(n => taken.set(n, f)));
  ['reply-capture/core.js', 'reply-capture/bg.js'].forEach(f => topLevelNames(read(f)).forEach(n =>
    assert.ok(!taken.has(n), `${f} の ${n} が ${taken.get(n)} と重なる`)));
});

test('メッセージ・保存・アラームの名前が、今の処理と重ならない', () => {
  const others = ['background.js', 'content.js', 'popup.js', 'linkedin-profile.js', 'profile-features.js'].map(read).join('\n');
  for (const name of ['rcCapture', 'rcPendingCaptures', 'rcSentCaptureKeys', 'rcCaptureStatus', 'snowWeReplyCaptureFlush']) {
    assert.ok(!others.includes(`'${name}'`) && !others.includes(`"${name}"`), `${name} はすでに使われている`);
  }
});

test('裏側は、いちばん最後に try で囲んで読み込む（失敗しても今の処理は動く）', () => {
  const bg = read('background.js');
  const at = bg.indexOf("importScripts('reply-capture/core.js', 'reply-capture/bg.js')");
  assert.ok(at > 0);
  const before = bg.slice(0, at);
  assert.ok(/try\s*\{\s*$/.test(before), 'try で囲んでいない');
  assert.ok(!/\n(?:async\s+)?function\s|\nchrome\./.test(bg.slice(at)), '読み込みのあとに今の処理が続いている');
});

test('写した読み取りは、送る名前だけを変えている', () => {
  const c = read('reply-capture/content.js');
  assert.ok(!c.includes('type: "capture"'), '古い名前（capture）で送っている');
  assert.ok(c.includes('type: "rcCapture"'));
});

console.log(`\n${passed} 件 OK`);
