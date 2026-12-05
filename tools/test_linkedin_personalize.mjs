// LinkedIn のプロフィール読み取り（linkedin-profile.js）と、AIの断り文の判定
// （personalize-guard.js）のテスト。
// 実行: node tools/test_linkedin_personalize.mjs
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { pickLinkedinProfileSections } = require('../linkedin-profile.js');
const { checkPersonalizedLine, describePersonalizeSkip, PERSONALIZE_SKIP_MARK } = require('../personalize-guard.js');

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.log(`FAIL ${name}\n     ${e.message}`); process.exitCode = 1; }
}

// 右の詳細パネルの文字（実機の並びを模したもの）
const panel = `Kota Imai
Senior Account Manager at Amazon
日本 東京都
メモ
前回の面談メモ: 年収相談
職歴
Senior Account Manager
Amazon · 2021年 – 現在
大手セラー向けの売上拡大を担当。担当アカウントの売上を前年比130%に伸長
Account Manager
楽天グループ株式会社 · 2017年 – 2021年
さらに表示
教育
同志社大学
商学部 · 2013年 – 2017年
スキル
アカウントマネジメント
データ分析
プロジェクト
3DCGアーティスト 採用プロジェクト
似た候補者
Divya Kotireddy
Senior Software Engineer`;

test('職歴・教育・スキルと見出しを残し、メモ・プロジェクト・似た候補者を捨てる', () => {
  const t = pickLinkedinProfileSections(panel);
  assert.match(t, /^Kota Imai/);
  assert.match(t, /【職歴】[\s\S]*Amazon · 2021年 – 現在/);
  assert.match(t, /前年比130%/);
  assert.match(t, /【教育】\n同志社大学/);
  assert.match(t, /【スキル】\nアカウントマネジメント/);
  assert.doesNotMatch(t, /面談メモ/);
  assert.doesNotMatch(t, /採用プロジェクト/);
  assert.doesNotMatch(t, /Divya/);
  assert.doesNotMatch(t, /さらに表示/);
});

test('英語UIの見出しでも読める', () => {
  const t = pickLinkedinProfileSections(`Jane Doe
Product Manager at Sony
Experience
Product Manager
Sony · 2020 – Present
Education
Keio University
Skills (12)
Roadmapping
Notes
private note`);
  assert.match(t, /【Experience】[\s\S]*Sony/);
  assert.match(t, /【Education】\nKeio University/);
  assert.match(t, /【Skills】\nRoadmapping/);
  assert.doesNotMatch(t, /private note/);
});

test('件数つきの見出し「スキル (5件)」も見出しとして扱う（実機の表示）', () => {
  const t = pickLinkedinProfileSections('Jingyi Yu\nプロジェクト (0)\nメッセージ (0)\n概要\nhello\n職歴\nAmazon\n教育\n東京大学\nスキル (5件)\nDistributed Systems');
  assert.match(t, /【スキル】\nDistributed Systems/);
  assert.doesNotMatch(t, /プロジェクト \(0\)/);
});

test('見出しが無いときは全体を返す（上限つき）', () => {
  assert.equal(pickLinkedinProfileSections('a\nb', 10), 'a\nb');
  assert.equal(pickLinkedinProfileSections('x'.repeat(50), 10).length, 10);
});

// ── AIの返事の判定 ──
test('普通のパーソナライズ文は通す', () => {
  const line = 'Amazonで大手セラー向けのアカウントマネジメントを担われ、担当売上を前年比130%に伸ばされてきた点が印象的で、このポジションをはじめ幅広い可能性があると感じます。';
  assert.deepEqual(checkPersonalizedLine(line), { ok: true, text: line });
});

test('実機で出た断りの文は止める', () => {
  const r = checkPersonalizedLine('プロフィール情報に3DCGアーティスト職に関連する実績の記載がないため作成できません');
  assert.equal(r.ok, false);
  assert.match(r.reason, /3DCG/);
});

test('【生成不可】の印は止めて、理由を取り出す', () => {
  const r = checkPersonalizedLine(`${PERSONALIZE_SKIP_MARK}営業職の経歴で、3DCGアーティストの求人とは関係がありません。`);
  assert.equal(r.ok, false);
  assert.equal(r.reason, '営業職の経歴で、3DCGアーティストの求人とは関係がありません。');
});

test('ほかの断りの言い回しも止める', () => {
  for (const t of [
    '申し訳ありませんが、プロフィールの情報が不足しているため文を作れません。',
    '職歴の記載が見当たりません。',
    'I cannot write this sentence.',
    '',
  ]) assert.equal(checkPersonalizedLine(t).ok, false, t);
});

test('画面の説明に、次にすること（プロフィールを開く）が入る', () => {
  const m = describePersonalizeSkip('職歴の記載がありません');
  assert.match(m, /職歴の記載がありません/);
  assert.match(m, /プロフィール/);
  assert.doesNotMatch(m, /求人/);
});

console.log(`\n${passed} passed`);
