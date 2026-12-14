// 送信の記録に足す特徴量（profile-features.js）のテスト。
// 実行: node tools/test_profile_features.mjs
//
// 画面の文章は、媒体の画面の形をまねた架空のもの（実在の候補者の文章は入れない）。
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const {
  extractProfileFeatures, desireMatch, maskSubject, extractSubjectFromBody, buildFeaturesRecord,
  isMissingScoutColumnError, stripNewScoutColumns, positionJobCategories, PF_FEATURE_KEYS,
} = require('../profile-features.js');

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.log(`FAIL ${name}\n     ${e.message}`); process.exitCode = 1; }
}

const NOW = new Date(2026, 11, 14, 12, 0, 0).getTime(); // 2026/12/14

// ── 媒体ごとの形（架空） ──
const RDS_LIKE = `
最終ログイン日 2026/12/11
35歳 男性
現年収 750万円
経験社数 3社
希望条件
希望職種
コンサルタント（ITコンサル）、経営企画
希望業種
コンサルティングファーム、IT・通信
経験職種
法人営業 / システムエンジニア
経験業種
ソフトウェア、金融
職務経歴
株式会社テスト商事 2019年4月〜現在
営業部 課長
マネジメント経験
あり（8名）
語学
英語 ビジネスレベル TOEIC 860点
学歴
東京テスト大学 経済学部 卒業
`;

const DODAX_LIKE = `
00123456
42歳
最終ログイン：3日以内
年収：1,050万円
転職回数：2回
経験職種：財務・経理
経験業種：メーカー（化学）
希望職種：財務・経理、経営企画
希望業種：特になし
マネジメント経験：なし
最終学歴
テスト大学大学院 理工学研究科 修了
`;

const BIZREACH_LIKE = `
現在の年収
900〜999万円
希望年収 1,200万円
転職回数 転職経験なし
経験職種
プロジェクトマネージャー
経験業種
自動車・自動車部品
最終ログイン 1週間以内
`;

// ビズリーチの詳細パネル（2026/12 の実際の画面の並びをまねた架空の値）。
// 上の行は見出しなし：年齢・性別・地域・今の年収・会員番号・最終ログイン（時計の印）・通数・更新
const BIZREACH_PANEL = `
38歳
男性
東京都
900～1,100万円
BU01234567
3日前
2通
1時間前更新
自分のメモ
コメントなし
ラベルなし
在籍企業名
株式会社テストサンプル
マネージャー
2018年4月 ~ 現在
学歴 / 学校名
大学卒
/
テスト大学
/
法学部
経験職種
経営 / 経営企画・経営戦略
8年
経験業種
金融 / 銀行・信託銀行
12年
言語
英語 / ビジネス会話 レベル
マネジメント経験
5人以下
希望職種
経営 / 経営企画・経営戦略
管理 / 財務
経営 / M&A・合併・提携
希望業種
商社 / 総合商社
金融 / アセットマネジメント
希望年収
1,500万円
希望勤務地
国内
`;

test('RDS の形：全部の項目が読める', () => {
  const f = extractProfileFeatures(RDS_LIKE, { now: NOW });
  assert.equal(f.last_login_days, 3);
  assert.equal(f.income_band, '700〜899');
  assert.equal(f.experienced_companies, 3);
  assert.equal(f.current_tenure, '5〜10年'); // 2019/4〜2026/12 = 7年8か月
  assert.deepEqual(f.desired_jobs, ['コンサルタント', 'ITエンジニア・SE', '経営企画・事業開発']);
  assert.deepEqual(f.desired_industries, ['コンサル', 'IT・通信']);
  assert.deepEqual(f.experienced_jobs, ['営業', 'ITエンジニア・SE']);
  assert.deepEqual(f.experienced_industries, ['IT・通信', '金融']);
  assert.equal(f.management, 'あり');
  assert.equal(f.management_size, '6〜10名');
  assert.equal(f.english, 'TOEIC 800〜');
  assert.equal(f.education, '大学');
  assert.deepEqual(f.missing, []);
});

test('doda X の形（同じ行に値）：転職回数は +1 社、学歴は大学院', () => {
  const f = extractProfileFeatures(DODAX_LIKE, { now: NOW });
  assert.equal(f.last_login_days, 3);
  assert.equal(f.income_band, '900〜1199');
  assert.equal(f.experienced_companies, 3);
  assert.deepEqual(f.experienced_jobs, ['財務・経理']);
  assert.deepEqual(f.experienced_industries, ['メーカー']);
  assert.deepEqual(f.desired_jobs, ['財務・経理', '経営企画・事業開発']);
  assert.deepEqual(f.desired_industries, ['その他']); // 「特になし」は分類しない値として残る
  assert.equal(f.management, 'なし');
  assert.equal(f.education, '大学院');
});

test('ビズリーチの形：希望年収は今の年収として読まない、転職経験なしは1社', () => {
  const f = extractProfileFeatures(BIZREACH_LIKE, { now: NOW });
  assert.equal(f.income_band, '900〜1199');
  assert.equal(f.experienced_companies, 1);
  assert.equal(f.last_login_days, 7);
  assert.deepEqual(f.experienced_jobs, ['PM・PMO']);
  assert.deepEqual(f.experienced_industries, ['メーカー']);
});

test('ビズリーチの詳細パネル：見出しなしの年収・最終ログイン、「大分類 / 小分類」、人数の「以下」', () => {
  const f = extractProfileFeatures(BIZREACH_PANEL, { now: NOW });
  assert.equal(f.income_band, '900〜1199'); // 上の行の今の年収（下限 900）。希望年収 1,500 は使わない
  assert.equal(f.last_login_days, 3); // 「1時間前更新」ではなく、会員番号のすぐ後ろの「3日前」
  assert.equal(f.current_tenure, '5〜10年');
  assert.deepEqual(f.experienced_jobs, ['経営企画・事業開発']); // 大分類の「経営」で「その他」を付けない
  assert.deepEqual(f.experienced_industries, ['金融']); // 「言語」の欄を業種として読まない
  assert.deepEqual(f.desired_jobs, ['経営企画・事業開発', '財務・経理']);
  assert.deepEqual(f.desired_industries, ['商社', '金融']);
  assert.equal(f.management, 'あり');
  assert.equal(f.management_size, '〜5名');
  assert.equal(f.english, 'ビジネス');
  assert.equal(f.education, '大学');
  assert.equal(f.received_scouts, 2);
  assert.equal(f.resume_updated_days, 0); // 「1時間前更新」
  // 経験社数はビズリーチの画面に無いので missing に入れない（入っていたら読み方が壊れた印になるように）
  assert.deepEqual(f.missing, []);
});

test('ビズリーチ以外では、ビズリーチだけの項目を missing に入れない', () => {
  const f = extractProfileFeatures(RDS_LIKE, { now: NOW });
  assert.equal(f.received_scouts, undefined);
  assert.deepEqual(f.missing, []);
});

test('ビズリーチの上の行が読めないときは missing に入る', () => {
  const f = extractProfileFeatures('BU01234567\n自分のメモ', { now: NOW });
  assert.ok(f.missing.includes('received_scouts') && f.missing.includes('resume_updated_days'));
  assert.ok(!f.missing.includes('experienced_companies'));
});

test('会員番号の後ろでも「更新」の行は最終ログインにしない', () => {
  const f = extractProfileFeatures('900万円\nBU01234567\n7分前更新\n0通', { now: NOW });
  assert.equal(f.last_login_days, null);
  assert.equal(f.resume_updated_days, 0);
  assert.equal(f.received_scouts, 0);
  assert.equal(f.income_band, '900〜1199');
});

test('読めない項目は missing に入る（媒体の画面が変わったことに気づける）', () => {
  const f = extractProfileFeatures('34歳\n株式会社テスト', { now: NOW });
  assert.deepEqual(f.missing, PF_FEATURE_KEYS);
});

test('学歴の欄が無ければ、記録している大学名から区分を決める', () => {
  assert.equal(extractProfileFeatures('', { univ: 'テスト大学大学院' }).education, '大学院');
  assert.equal(extractProfileFeatures('', { univ: 'テスト工業高等専門学校' }).education, '短大・専門・高専');
});

test('最終ログインのいろいろな書き方', () => {
  const d = t => extractProfileFeatures(t, { now: NOW }).last_login_days;
  assert.equal(d('最終ログイン 本日'), 0);
  assert.equal(d('最終ログイン：2時間前'), 0);
  assert.equal(d('24時間以内にログイン'), 0);
  assert.equal(d('最終ログイン日\n昨日'), 1);
  assert.equal(d('最終ログイン 2週間以内'), 14);
  assert.equal(d('最終ログイン 1ヶ月以内'), 30);
  assert.equal(d('最終ログイン日：12/1'), 13);
  assert.equal(d('最終ログイン日：12月20日'), 359); // 未来の日付は去年とみなす
  assert.equal(d('最終ログイン日（降順）'), null); // 並び替えの見出しは読まない
});

test('性別は読まない（記録に性別の項目が無い）', () => {
  const f = extractProfileFeatures('性別：女性\n年収 600万円', { now: NOW });
  assert.ok(!JSON.stringify(f).includes('女性'));
  assert.ok(!('gender' in f));
});

test('分類の名前だけを残し、自由な文章は残さない', () => {
  const f = extractProfileFeatures('希望職種：社長室で新しい挑戦をしたい（具体的には〇〇株式会社のような）', { now: NOW });
  assert.deepEqual(f.desired_jobs, ['その他']);
  assert.ok(!JSON.stringify(f).includes('社長室'));
});

test('ポジションの職種：コンサルタントは必ず付き、名前から IT・財務などを足す', () => {
  assert.deepEqual(positionJobCategories('AC）SAPコンサルタント（財務会計）'),
    ['コンサルタント', 'ITエンジニア・SE', '財務・経理']);
  assert.deepEqual(positionJobCategories('PwC｜戦略コンサルタント'), ['コンサルタント']);
  assert.deepEqual(positionJobCategories(''), []);
});

test('希望とポジションの一致', () => {
  assert.equal(desireMatch({ desired_jobs: ['コンサルタント'] }, 'AC）戦略'), 'match');
  assert.equal(desireMatch({ desired_industries: ['コンサル'] }, ''), 'match');
  assert.equal(desireMatch({ desired_jobs: ['財務・経理'] }, 'AC）SAPコンサルタント（財務会計）'), 'partial');
  assert.equal(desireMatch({ desired_jobs: ['営業'] }, 'AC）SAPコンサルタント（財務会計）'), 'none');
  assert.equal(desireMatch({ desired_jobs: null, desired_industries: null }, 'AC）戦略'), null);
});

test('件名の宛名を伏せる', () => {
  assert.equal(maskSubject('山田様へ｜【年収1000万〜】戦略コンサルのご案内', ''), '〇〇様へ|【年収1000万〜】戦略コンサルのご案内');
  assert.equal(maskSubject('【山田 太郎様】ご経験を活かせるポジション', '山田 太郎'), '【〇〇様】ご経験を活かせるポジション');
  assert.equal(maskSubject('ITコンサルタントのご案内（〇〇株式会社ご出身の方へ）', ''), 'ITコンサルタントのご案内(〇〇株式会社ご出身の方へ)');
  assert.equal(maskSubject('', '山田'), '');
});

test('送信の通信の中身から件名を取り出す', () => {
  assert.equal(extractSubjectFromBody(JSON.stringify({ subject: '戦略コンサルのご案内', body: 'x'.repeat(300) })), '戦略コンサルのご案内');
  assert.equal(extractSubjectFromBody(JSON.stringify({ scoutSendRequest: JSON.stringify({ mailTitle: 'ITコンサル募集', message: 'y'.repeat(200) }) })), 'ITコンサル募集');
  assert.equal(extractSubjectFromBody('title=%E4%BB%B6%E5%90%8D%E3%81%A7%E3%81%99&body=abc'), '件名です');
  assert.equal(extractSubjectFromBody(JSON.stringify({ body: 'x'.repeat(300) })), '');
  assert.equal(extractSubjectFromBody('壊れた中身'), '');
});

test('記録に入れる形：取り違え防止の印は外し、件名と一致を足す', () => {
  const f = extractProfileFeatures(RDS_LIKE, { now: NOW });
  const rec = buildFeaturesRecord({ ...f, _for: 'rds_1' }, { positionName: 'AC）戦略', subject: '佐藤様 ご案内', name: '' });
  assert.ok(!('_for' in rec));
  assert.equal(rec.desire_match, 'match');
  assert.equal(rec.subject, '〇〇様 ご案内');
  assert.equal(buildFeaturesRecord(null, {}), null);
  const subjectOnly = buildFeaturesRecord(null, { subject: 'ご案内' });
  assert.equal(subjectOnly.subject, 'ご案内');
  assert.deepEqual(subjectOnly.missing, PF_FEATURE_KEYS);
});

test('Supabase に列がまだ無いときは、足した列を外して送り直す', () => {
  assert.ok(isMissingScoutColumnError(400, '{"code":"PGRST204","message":"Could not find the \'features\' column of \'scouts\' in the schema cache"}'));
  assert.ok(!isMissingScoutColumnError(400, '{"message":"invalid input syntax for type integer"}'));
  assert.ok(!isMissingScoutColumnError(409, 'PGRST204'));
  const d = stripNewScoutColumns({ platform: 'rds', features: { a: 1 }, features_version: '1' });
  assert.deepEqual(d, { platform: 'rds' });
});

// ── つなぎ込み（content.js・manifest・background.js） ──
const { readFileSync } = await import('node:fs');
const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('送信を記録する呼び出しは、すべて件名（と特徴量）を渡す', () => {
  const src = read('content.js');
  const calls = [...src.matchAll(/recordScoutSent\(([^;]*?)\);/gs)].map(m => m[1])
    .filter(c => !/^candidateId, info, templateName, templateRaw = ''/.test(c)); // 定義そのものは除く
  assert.ok(calls.length >= 6, `呼び出しが ${calls.length} 件しか見つからない`);
  calls.forEach(c => assert.match(c, /subject/, `件名を渡していない呼び出し: recordScoutSent(${c.slice(0, 80)}…)`));
});

test('特徴量は、控えたときの候補者と送った候補者が同じときだけ付ける', () => {
  const src = read('content.js');
  assert.match(src, /opts\.features\._for === candidateId/);
});

test('profile-features.js を content.js より先に読み込み、background.js でも読み込む', () => {
  const manifest = JSON.parse(read('manifest.json'));
  const js = manifest.content_scripts.find(c => c.js.includes('content.js')).js;
  assert.ok(js.indexOf('profile-features.js') >= 0 && js.indexOf('profile-features.js') < js.indexOf('content.js'));
  assert.match(read('background.js'), /importScripts\('profile-features\.js'\)/);
});

test('profile-features.js の名前が content.js・background.js と重ならない', () => {
  const names = [...read('profile-features.js').matchAll(/^(?:const|function|let)\s+([A-Za-z_]\w*)/gm)].map(m => m[1]);
  for (const f of ['content.js', 'background.js', 'linkedin-profile.js', 'shared-config.js', 'staff-from-account.js']) {
    const src = read(f);
    for (const n of names) assert.ok(!new RegExp(`^\\s*(?:const|let|var|(?:async\\s+)?function|class)\\s+${n}\\b`, 'm').test(src), `${f} にも ${n} がある`);
  }
});

console.log(`\n${passed} 件 OK`);
