// 会社のアカウントから担当者名を決める処理（staff-from-account.js）のテスト。
// 実行: node tools/test_staff_from_account.mjs
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { staffNameFromEmail, recruiterFixFor, STAFF_BY_ACCOUNT_NAME, romajiToHiragana } = require('../staff-from-account.js');

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.log(`FAIL ${name}\n     ${e.message}`); process.exitCode = 1; }
}

test('@ の前の最初のローマ字で担当者名を決める', () => {
  assert.equal(staffNameFromEmail('taichi.example@snow-we.jp'), 'たいち');
  assert.equal(staffNameFromEmail('Taketo.Example@SNOW-WE.JP'), 'たけと');
  assert.equal(staffNameFromEmail('yuki_example@snow-we.jp'), 'ゆうき');
  assert.equal(staffNameFromEmail('reishiro@snow-we.jp'), 'れいしろう');
  assert.equal(staffNameFromEmail('kojiro.example@snow-we.jp'), 'こうじ');
});

test('一覧に無い新しい人は、ローマ字をひらがなにして決める', () => {
  assert.equal(staffNameFromEmail('kokona.example@snow-we.jp'), 'ここな');
  assert.equal(staffNameFromEmail('shota.example@snow-we.jp'), 'しょた');
  assert.equal(romajiToHiragana('shota'), 'しょた');
  assert.equal(romajiToHiragana('jun'), 'じゅん');
  assert.equal(romajiToHiragana('kenta'), 'けんた');
  assert.equal(romajiToHiragana('ryouhei'), 'りょうへい');
  assert.equal(romajiToHiragana('kazuya'), 'かずや');
  assert.equal(romajiToHiragana('takka'), 'たっか');
  assert.equal(romajiToHiragana('nana'), 'なな');
  assert.equal(romajiToHiragana('chihiro'), 'ちひろ');
  assert.equal(romajiToHiragana('tsubasa'), 'つばさ');
  // 読めない綴りなら決めない
  assert.equal(romajiToHiragana('xavier'), '');
  assert.equal(romajiToHiragana('a1'), '');
});

test('会社以外のアカウント・共用アドレスでは決めない', () => {
  assert.equal(staffNameFromEmail('taichi.example@gmail.com'), '');
  assert.equal(staffNameFromEmail('kokona.example@gmail.com'), '');
  assert.equal(staffNameFromEmail('recruit@snow-we.jp'), '');
  assert.equal(staffNameFromEmail(''), '');
  assert.equal(staffNameFromEmail(null), '');
});

test('ほかの人の名前が選ばれていたら、アカウントの名前に直す（こうじのPCで「たけと」の例）', () => {
  const fix = recruiterFixFor('koji.example@snow-we.jp', { recruiter: 'たけと', url: 'https://example' }, 'たけと');
  assert.deepEqual(fix, {
    gasSettings: { recruiter: 'こうじ', url: 'https://example' }, recruiterName: 'こうじ', recruiterBeforeAccount: 'たけと',
  });
});

test('名前が合っていれば何もしない。決められないアカウントでも何もしない', () => {
  assert.equal(recruiterFixFor('taichi.example@snow-we.jp', { recruiter: 'たいち' }, 'たいち'), null);
  assert.equal(recruiterFixFor('info@snow-we.jp', { recruiter: 'たけと' }, 'たけと'), null);
  // 片方だけ違っても直す
  assert.equal(recruiterFixFor('taichi.example@snow-we.jp', { recruiter: 'たいち' }, '').recruiterName, 'たいち');
});

// 担当者名の選択肢は popup.js が STAFF_BY_ACCOUNT_NAME から作る（名前を足す場所を1か所にするため）。
// そのためには popup.html が staff-from-account.js を popup.js より先に読み込んでいる必要がある
test('popup の担当者名の選択肢は STAFF_BY_ACCOUNT_NAME から作る', () => {
  const html = readFileSync(new URL('../popup.html', import.meta.url), 'utf8');
  const staffAt = html.indexOf('<script src="staff-from-account.js">');
  const popupAt = html.indexOf('<script src="popup.js">');
  assert.ok(staffAt >= 0 && popupAt > staffAt, 'staff-from-account.js を popup.js より先に読み込む');
  const js = readFileSync(new URL('../popup.js', import.meta.url), 'utf8');
  assert.ok(/function fillRecruiterOptions[\s\S]*?STAFF_BY_ACCOUNT_NAME/.test(js));
  assert.ok(js.includes('fillRecruiterOptions();'));
});

test('background.js が staff-from-account.js を読み込んでいる', () => {
  const bg = readFileSync(new URL('../background.js', import.meta.url), 'utf8');
  assert.ok(bg.includes("importScripts('staff-from-account.js')"));
});

console.log(`\n${passed} 件 OK`);
