// 送信の記録まわりの判定のテスト（content.js の関数を取り出して動かす）
//   node tools/test_record_logic.mjs
// content.js はブラウザの画面で動くため、そのままでは読み込めない。名前を指定した関数・定数だけを
// 文字列として取り出して確かめる。
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const src = readFileSync(new URL('../content.js', import.meta.url), 'utf8');

// 「function 名前(」または「const 名前 =」から、対応する閉じかっこまでを取り出す
function pick(name) {
  const m = src.match(new RegExp(`^(?:async\\s+)?function\\s+${name}\\s*\\(|^const\\s+${name}\\s*=`, 'm'));
  if (!m) throw new Error(`content.js に ${name} が無い`);
  const i = m.index;
  if (/^const/.test(m[0])) {
    let depth = 0, j = src.indexOf('=', i) + 1;
    for (; j < src.length; j++) {
      const c = src[j];
      if (c === "'" || c === '"' || c === '`') { for (j++; j < src.length && src[j] !== c; j++) if (src[j] === '\\') j++; continue; }
      if (c === '{' || c === '(' || c === '[') depth++;
      else if (c === '}' || c === ')' || c === ']') depth--;
      else if (c === ';' && depth === 0) break;
    }
    return src.slice(i, j + 1);
  }
  let j = src.indexOf('{', src.indexOf(')', i));
  let depth = 0;
  for (; j < src.length; j++) {
    const c = src[j];
    if (c === "'" || c === '"' || c === '`') { for (j++; j < src.length && src[j] !== c; j++) if (src[j] === '\\') j++; continue; }
    if (c === '/' && src[j + 1] === '/') { j = src.indexOf('\n', j); continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) break;
  }
  return src.slice(i, j + 1);
}

const names = ['isSameLocalDay', 'recordedMessage', 'dodaxMemberNumbersIn', 'UNSURE_CANDIDATE_REMARK', 'judgeRepeatedSendRequest',
  'RECORD_DEDUPE_MS', 'SAME_SEND_EVENT_MS', 'needsCandidateRecheck', 'dodaxHeaderBasics', 'PREFECTURES', 'residenceFromPanelText', 'prefectureTokenIn', 'HEADER_BLOCK_MAX_CHARS', 'residenceNearAge', 'positionFromScoutBody', 'POSITION_FIRMS', 'firmOfPosition', 'templateConflictsWithBody', 'NOT_SEND_REQUESTS',
  'LINKEDIN_SCHOOL_RE', 'LINKEDIN_NARROW_SCHOOL_RE', 'LINKEDIN_GRAD_RE', 'LINKEDIN_BACHELOR_RE', 'LINKEDIN_UNIV_LEVEL_RE', 'isSchoolPhrase', 'linkedinUnivFromLines', 'isLongCompanyName',
  'acceptDodaxReread', 'mergeFilledInfo', 'trimFaculty', 'cleanUnivName'];
const ctx = vm.createContext({ console });
vm.runInContext(names.map(pick).join('\n') +
  `\n;globalThis.api = { ${names.join(', ')} };`, ctx);
const api = ctx.api;

let n = 0;
const t = (name, fn) => { fn(); n++; console.log(`✓ ${name}`); };

t('同じ日かどうか（この PC の時計で）', () => {
  const d = (h, day = 2) => new Date(2026, 11, day, h, 0).getTime();
  assert.equal(api.isSameLocalDay(d(9), d(23)), true);
  assert.equal(api.isSameLocalDay(d(23, 1), d(0, 2)), false);
  assert.equal(api.isSameLocalDay(0, d(9)), false);
  assert.equal(api.isSameLocalDay(undefined, d(9)), false);
});

t('記録できたときの文言（担当者・会社・年齢）。担当者が空・候補者を確かめられなかったときは注意を出す', () => {
  assert.equal(api.recordedMessage({ company: '日本製鉄株式会社', age: '40歳' }, 'たいち', false), '記録しました（たいち・日本製鉄株式会社・40歳）');
  assert.equal(api.recordedMessage({}, 'たいち', false), '記録しました（たいち）');
  assert.ok(api.recordedMessage({ company: 'NEC' }, 'たいち', false, '').startsWith('記録しましたが、ポジションが分かりませんでした'));
  assert.equal(api.recordedMessage({ company: 'NEC', age: '40' }, 'たいち', false, 'AC）セキュリティコンサルタント - TEC'),
    '記録しました（たいち・NEC・40歳）ポジション：AC）セキュリティコンサルタント - TEC');
  assert.ok(api.recordedMessage({ company: 'NEC' }, '', false).startsWith('記録しましたが、担当者名が空です'));
  assert.ok(api.recordedMessage({ company: 'NEC' }, 'たいち', true).startsWith('記録しましたが、候補者を確かめられませんでした'));
});

t('doda X: 「00」で始まる8桁の数字が1種類だけなら会員番号として使える', () => {
  assert.deepEqual([...api.dodaxMemberNumbersIn('山田 00950456\n00950456 32歳')], ['00950456']);
  assert.deepEqual([...api.dodaxMemberNumbersIn('00950456 / 00920421')].sort(), ['00920421', '00950456']); // 2種類 → 使わない
  assert.deepEqual([...api.dodaxMemberNumbersIn('2026年11月21日 20261121 12345678')], []); // 日付などは拾わない
  assert.deepEqual([...api.dodaxMemberNumbersIn('100950456')], []); // 9桁の一部は拾わない
});

t('候補者を確かめられなかった記録の備考は、集計の側（gas/送信記録チェック.gs）が見分ける文字と同じ', () => {
  assert.equal(api.UNSURE_CANDIDATE_REMARK, '続けての送信で候補者を確かめられなかった');
  assert.ok(src.includes('...(opts && opts.forceNew ? { remarks: UNSURE_CANDIDATE_REMARK } : {})'));
});

t('同じ候補者を同じ日にもう一度記録しない（送信の通信で確かめた別の送信は除く）', () => {
  assert.ok(src.includes('if (isSameLocalDay(prev && prev.date, now)) {'));
  assert.ok(/if \(!\(opts && opts\.forceNew\)\) \{\s*try \{\s*const prev = \(await getScoutHistory\(\)\)\[candidateId\];/.test(src));
});

t('続けての送信の判定（3秒未満は同じ送信、5分までは続けて送った）', () => {
  const last = { id: 'rds_mid_A', at: 1_000_000 };
  assert.equal(api.judgeRepeatedSendRequest('rds_mid_A', last, 1_000_000 + 1500), 'same-event');
  assert.equal(api.judgeRepeatedSendRequest('rds_mid_A', last, 1_000_000 + 9_000), 'repeat');
  assert.equal(api.judgeRepeatedSendRequest('rds_mid_B', last, 1_000_000 + 9_000), 'new');
});

t('送信の通信で確かめた送信は、前に記録した候補者に見えても捨てずに読み直す（ゆうき doda X 11/24・11/29 の取りこぼし）', () => {
  const at = (h, m, day = 29) => new Date(2026, 10, day, h, m).getTime();
  // 直前（5分以内）と同じ候補者
  assert.equal(api.needsCandidateRecheck('repeat', at(20, 15), at(20, 18)), 'repeat');
  // 今日の別の送信（5分より前）と同じ候補者。以前はここで黙って捨てていた
  assert.equal(api.needsCandidateRecheck('new', at(20, 10), at(20, 18)), 'recorded-today');
  // 前の日に記録した人・初めての人は読み直さない
  assert.equal(api.needsCandidateRecheck('new', at(20, 10, 28), at(20, 18)), '');
  assert.equal(api.needsCandidateRecheck('new', 0, at(20, 18)), '');
  // 同じ送信の通信が二重に届いたもの（3秒未満）は、もともと記録しない
  assert.equal(api.needsCandidateRecheck('same-event', at(20, 18), at(20, 18)), '');
  // 読み直しても同じなら、備考付きで記録する（forceNew で「同じ日」の確認を通らない）
  assert.ok(src.includes('const recheck = needsCandidateRecheck(verdict, prevRecordedAt, sendAt);'));
  assert.ok(/if \(recheck\) \{[\s\S]{0,600}forceNew = true;/.test(src));
  assert.ok(/recordScoutSent\(candidateId, info, templateName, bodyText, fallbackPosition, \{ forceNew[ ,}]/.test(src));
});

t('doda X の送信画面の基本情報は、宛先の会員番号の見出しから読む（ページに残った別の人の見出しを拾わない）', () => {
  // 12/7 の実例：画面は 39歳・埼玉県の人なのに、前の画面に残った 44歳・福岡県の人の見出しを読んでいた
  const page = [
    '00811111', '44歳', '男性', '福岡県', '現職', '2社', '700 ～ 799万円',
    'スカウト送信',
    '最終ログイン07/30 (木)', '00324721', '39歳 | 男性 | 埼玉県 | 現職 | 3社 | 1,000 ～ 1,199万円 | スカウト送信済',
    '基本情報', '在籍企業', '株式会社 日立製作所',
    '差出人', '桝井 浩二良', '宛先', '00324721', '職務経歴書',
  ].join('\n');
  assert.deepEqual({ ...api.dodaxHeaderBasics(page) }, { age: '39歳', gender: '男性', area: '埼玉県', income: '1,000～1,199万円' });
  // 宛先が無いレジュメ画面は、会員番号が1つだけのときに限る
  assert.equal(api.dodaxHeaderBasics('00811111\n44歳\n00324721\n39歳')?.age, undefined);
  assert.equal(api.dodaxHeaderBasics('00324721\n39歳 男性 埼玉県').age, '39歳');
});


t('住まいは、居住地・現住所などの欄の見出しのすぐ後ろの都道府県だけ読む', () => {
  assert.equal(api.residenceFromPanelText('41歳 男性\n居住地：千葉県\n希望勤務地：東京都'), '千葉県');
  assert.equal(api.residenceFromPanelText('現住所\n神奈川県横浜市'), '神奈川県');
  assert.equal(api.residenceFromPanelText('住所 | 大阪府'), '大阪府');
  assert.equal(api.residenceFromPanelText('お住まい: 海外'), '海外');
  // 見出しが無ければ、希望勤務地や経歴の文の県は採らない
  assert.equal(api.residenceFromPanelText('希望勤務地：東京都・埼玉県\n2015年 埼玉県庁に入庁\n本社住所 東京都港区'), '');
});

// 画面の要素の代わり（innerText・children・parentElement・querySelectorAll だけ）
function el(textOrKids) {
  const node = { children: [], parentElement: null };
  if (typeof textOrKids === 'string') node.own = textOrKids;
  else { node.children = textOrKids; textOrKids.forEach(c => { c.parentElement = node; }); }
  Object.defineProperty(node, 'innerText', { get() { return node.own != null ? node.own : node.children.map(c => c.innerText).join('\n'); } });
  node.querySelectorAll = () => { const out = []; const walk = n => n.children.forEach(c => { out.push(c); walk(c); }); walk(node); return out; };
  return node;
}

t('見出しの言葉が無くても、年齢と同じ見出しの行の都道府県を住まいとして読む', () => {
  assert.equal(api.prefectureTokenIn('41歳 | 男性 | 千葉県 | 現職'), '千葉県');
  assert.equal(api.prefectureTokenIn('41歳 / 東京都港区'), '東京都');
  assert.equal(api.prefectureTokenIn('2015年 埼玉県庁に入庁'), '');
  assert.equal(api.prefectureTokenIn('東京都・神奈川県'), '');

  const header = el([el('山田 太郎'), el([el('41歳'), el('男性'), el('千葉県')])]);
  const career = el([el('職務経歴'), el('2015年 埼玉県庁に入庁。' + 'x'.repeat(400)), el('希望勤務地'), el('東京都')]);
  const panel = el([header, career]);
  assert.equal(api.residenceNearAge(panel, '41歳'), '千葉県');
  // 見出しの行に都道府県が無ければ、経歴や希望勤務地の県は採らない
  const panel2 = el([el([el('41歳'), el('男性')]), career]);
  assert.equal(api.residenceNearAge(panel2, '41歳'), '');
  // 1つの文字にまとまっている見出し（doda X の形）
  assert.equal(api.residenceNearAge(el([el('39歳 | 男性 | 埼玉県 | 現職 | 3社'), career]), '39歳'), '埼玉県');
});


t('テンプレートを選ばずに送ったスカウトは、本文からポジション名を読む（12/1〜12/5 の実際の書き方）', () => {
  const intro = '初めまして。\n\nハイクラス転職エージェント、株式会社Snow-we.Inc代表の桝井と申します。\n\n';
  const f = b => JSON.parse(JSON.stringify(api.positionFromScoutBody(b)));
  assert.deepEqual(f(intro + '貴方様のご経歴を拝見し、アクセンチュアが求めるBPO業務改革コンサルタントのポジションに高い親和性を感じ、ご連絡いたしました。'),
    { firm: 'アクセンチュア', phrase: 'BPO業務改革コンサルタント' });
  assert.deepEqual(f(intro + '貴方様のご経歴を拝見し、EYが求める【TC-Digital Engineering】DXコンサルタントのポジションに高い親和性を感じ'),
    { firm: 'EY', phrase: '【TC-Digital Engineering】DXコンサルタント' });
  assert.deepEqual(f(intro + '貴方様のご経歴を拝見し、デロイトが求めるTMT（半導体スペシャリスト）のポジションに'),
    { firm: 'デロイト', phrase: 'TMT（半導体スペシャリスト）' });
  assert.deepEqual(f(intro + 'このポジションやその他にも多くの可能性があると感じます。\n\n【ポジション詳細：製造業・物流プロセスDXコンサルタント】\n◆業務内容'),
    { phrase: '製造業・物流プロセスDXコンサルタント' });
  assert.deepEqual(f(intro + '【UIUXデザイナーのポジションに関して】\n◆業務内容'), { phrase: 'UIUXデザイナー' });
  assert.deepEqual(f(intro + 'アクセンチュアが今最も注力しているポジションの一つである「Data & AIコンサルタント」のポジションに推薦させて頂きたく'),
    { phrase: 'Data & AIコンサルタント' });
  assert.deepEqual(f(intro + '本ポジションでは、人事制度や業務改革に携わります。\n\n【募集ポジション】\nHR Transformation\n（HR部門効率化 / 高度化・HRシステム構想等の人事機能変革領域）\n\n◆ポジション概要'),
    { phrase: 'HR Transformation（HR部門効率化 / 高度化・HRシステム構想等の人事機能変革領域）' });
});

t('ほかによくある書き方も読む。名前を指していない本文（会社紹介など）・空の本文は決めつけない', () => {
  const f = b => JSON.parse(JSON.stringify(api.positionFromScoutBody(b)));
  assert.deepEqual(f('ご経歴を拝見し、アクセンチュアの「人事・組織コンサルタント」ポジションでご活躍いただける可能性を感じ、ご連絡いたしました。'),
    { firm: 'アクセンチュア', phrase: '人事・組織コンサルタント' });
  assert.deepEqual(f('その他ご経歴を拝見し、アクセンチュアの「銀行領域」コンサルタントポジションが求める人財要件に高い親和性を感じ'),
    { firm: 'アクセンチュア', phrase: '銀行領域コンサルタント' });
  assert.deepEqual(f('ご経歴を拝見し、アクセンチュアのライフサイエンス領域のコンサルタントポジションが求める人財要件に非常に高い親和性を感じ'),
    { firm: 'アクセンチュア', phrase: 'ライフサイエンス領域のコンサルタント' });
  const general = '候補者様\n\n初めまして！\nハイクラス転職エージェント、株式会社Snow-we.Inc代表の桝井と申します。\n\n'
    + '単なる求人のご紹介ではなく、これまでのキャリアの価値を紐解きます。\n'
    + '「どの企業・ポジションであれば市場価値を最大化できるのか」という部分まで含めて、丁寧にご支援したいと考えております。\n'
    + 'ポジション詳細のご紹介の前に、少しだけ弊社と当方のご紹介をさせてください。\n'
    + '当方の経験上、面接次第ではありますが、かなり高い確度で本ポジションにてオファーが出ると感じます。\n';
  assert.deepEqual(f(general), {});
  assert.deepEqual(f('ご連絡ありがとうございます。ぜひ、一度まずはカジュアルにオンライン面談しましょう。'), {});
  assert.deepEqual(f(''), {});
  assert.deepEqual(f(undefined), {});
});

t('Greenのメッセージ画面からの返信はスカウトとして数えない（スカウト送信の通信は別）', () => {
  const re = api.NOT_SEND_REQUESTS.green;
  assert.ok(re.test('https://www.green-japan.com/green_compass/apis/v1/agent/message_threads/6107396/messages'));
  assert.ok(!re.test('https://www.green-japan.com/green_compass/apis/v1/agent/scouts'));
  assert.ok(!re.test('https://www.green-japan.com/green_compass/apis/v1/agent/message_threads/6107396/messages/read'));
});

t('テンプレートと本文のポジションの会社が食い違うときだけ本文を正とする（11/24 の実例）。勤め先の会社名とは取り違えない', () => {
  assert.equal(api.firmOfPosition('AC）セキュリティコンサルタント - TEC'), 'アクセンチュア');
  assert.equal(api.firmOfPosition('Fin）AC_戦略コンサル'), 'アクセンチュア');
  assert.equal(api.firmOfPosition('DTC(マーケ)'), 'デロイト');
  assert.equal(api.firmOfPosition('Fin）BC（名古屋）'), 'ベイカレント');
  assert.equal(api.firmOfPosition('Snow-we'), '');
  const head = '貴方様のご経歴を拝見し、';
  assert.equal(api.templateConflictsWithBody('カタリス（戦略コンサルタント）', head + 'アクセンチュアが求めるセキュリティコンサルタントのポジションに高い親和性を感じ'), true);
  assert.equal(api.templateConflictsWithBody('カタリス（戦略コンサルタント）', head + 'EYが求める金融リスクコンサルタントのポジションに高い親和性を感じ'), true);
  assert.equal(api.templateConflictsWithBody('AC）セキュリティコンサルタント - TEC', head + 'アクセンチュアが求めるセキュリティコンサルタントのポジションに'), false);
  assert.equal(api.templateConflictsWithBody('DTC）マーケティング', head + 'デロイトが求めるCustomer Strategy Operationのポジションに'), false);
  // 本文に勤め先として別の会社が出るだけなら食い違いではない
  assert.equal(api.templateConflictsWithBody('AC）戦略コンサルタント', 'PwCコンサルティングでのご経験を拝見し、ぜひご紹介したく'), false);
  // 会社が分からないテンプレート名（Snow-we など）では決めない
  assert.equal(api.templateConflictsWithBody('Snow-we', head + 'アクセンチュアが求めるセキュリティコンサルタントのポジションに'), false);
});

t('LinkedIn の大学名：「教育」欄から読む。学校が複数なら学部の大学を選ぶ（12/10 信州⇔テキサス大学の実例）', () => {
  const f = api.linkedinUnivFromLines;
  // 1校だけ（大学院の行でもそのまま）
  assert.equal(f(['職歴', 'A社のエンジニア · 2016年 – 現在', '教育', 'プロフィールの学歴です', '名古屋大学、大学院工学研究科 · 2003年 – 2005年']), '名古屋大学');
  // 大学院（留学先）が先頭、学部が後ろ
  assert.equal(f(['教育', 'プロフィールの学歴です', 'テキサス大学、Master of Science · 2012年 – 2014年', '信州大学、工学部 · 2008年 – 2012年']), '信州大学');
  assert.equal(f(['教育', 'グロービス経営大学院、MBA · 2019年 – 2021年', '関西学院大学、経済学部 · 2005年 – 2009年']), '関西学院大学');
  assert.equal(f(['Education', 'Harvard Business School, MBA · 2015 – 2017', 'Keio University, Bachelor of Economics · 2008 – 2012']), 'Keio University');
  // 学士と書いていなくても、大学院でない大学を選ぶ（高校より大学）
  assert.equal(f(['教育', '東京大学、大学院 · 2014年 – 2016年', '京都大学 · 2010年 – 2014年', '灘高等学校 · 2007年 – 2010年']), '京都大学');
  // 以前は空欄になった学校名
  assert.equal(f(['教育', 'Massachusetts Institute of Technology, Bachelor of Science · 2010 – 2014']), 'Massachusetts Institute of Technology');
  assert.equal(f(['教育', '青山学院、文学部 · 2001年 – 2005年']), '青山学院');
  assert.equal(f(['教育', 'HAL東京専門学校 · 2010年 – 2012年']), 'HAL東京専門学校');
  assert.equal(f(['教育', 'INSEAD、MBA · 2018年 – 2019年']), 'INSEAD');
  // 欄の外（会社名の Institute など）は拾わない
  assert.equal(f(['Analyst, Nomura Research Institute', '職歴', 'NRIのアナリスト · 2020年 – 現在', '教育', 'プロフィールの学歴です']), '');
  assert.equal(f(['Analyst, Nomura Research Institute', '職歴', 'NRIのアナリスト · 2020年 – 現在']), '');
  // 「教育」の見出しが無い画面は以前どおり
  assert.equal(f(['小久保 慎平', '教育  名古屋大学、大学院工学研究科 · 2003年 – 2005年']), '名古屋大学');
  assert.equal(f(['田中', '早稲田大学']), '早稲田大学');
  assert.equal(f([]), '');
});

t('長い社名は社名とみなし、社名を含む文章は社名とみなさない（12/21 ビズリーチ、12/22〜23 LinkedIn の実例）', () => {
  const f = api.isLongCompanyName;
  for (const v of ['マッキンゼー・アンド・カンパニー・インコーポレイテッド・ジャパン', 'Tokyo Electric Power Company Holdings, Incorporated',
    'NEC Networks & System Integration Corporation']) assert.equal(f(v), true, v);
  for (const v of ['MDロジス株式会社に新卒入社。国内物流センターの運営を担当', '大手メーカーにて新規事業の立ち上げとグローバル展開を担当しながら海外拠点を統括',
    'Sample Cloud helping customers build things', 'Aの事業開発｜Bの経営企画｜Cのアライアンス', 'あ'.repeat(81), '']) assert.equal(f(v), false, v);
});

t('大学名：「○○大学院大学」「○○大学専門職大学院」の末尾を落とさない（RDS 12/30「大学院」の実例）', () => {
  const same = ['大学院大学', '北陸先端科学技術大学院大学', 'グロービス経営大学院大学', '明治大学専門職大学院', 'テスト大学法科大学院', 'テスト大学大学院', '日本航空大学校'];
  for (const v of same) assert.equal(api.cleanUnivName(v), v);
  // 学校の種別が重なった表示は、これまでどおり縮める（Green）
  for (const [raw, want] of [['シンガポール国立大学大学', 'シンガポール国立大学'], ['首都大学東京大学', '首都大学東京'], ['金沢大学大学院大学院', '金沢大学大学院'],
    ['金沢大学大学院大学', '金沢大学大学院'], ['東北電子専門学校専門学校', '東北電子専門学校'], ['東京大学大学院工学系研究科', '東京大学大学院']]) assert.equal(api.cleanUnivName(raw), want);
});

t('大学名：学校名の欄に書かれた学部・研究科を落とし、ほかの書き方は変えない（ビズリーチ 12/31 の実例）', () => {
  for (const [raw, want] of [
    ['テスト大学 文学部 人文学科 社会学専修（社会政策•統計）', 'テスト大学'],
    ['信州大学農学部', '信州大学'], ['関西学院大学経済学部', '関西学院大学'], ['専修大学 経済学部', '専修大学'],
    ['一橋大学大学院 経営管理研究科 経営管理プログラム（MBA）', '一橋大学大学院'], ['東京工業大学 大学院生命理工学研究科', '東京工業大学大学院'],
    ['北海道大学大学院理学院', '北海道大学大学院'], ['北海道大学工学院', '北海道大学'],
    ['奈良先端科学技術大学院大学 情報科学研究科', '奈良先端科学技術大学院大学'], ['首都大学東京 都市教養学部', '首都大学東京'],
    ['国立大学法人テスト大学 工学部', 'テスト大学'],
  ]) assert.equal(api.trimFaculty(raw), want);
  for (const v of ['', '上智', '大学院大学至善館', '九州大学 大学院', '首都大学東京（現 東京都立大学）', '大阪市立大学（現 大阪公立大学）', '早稲田大学法大学院',
    'エモリー大学 ゴイズエタ経営大学院', '中央大学ビジネススクール', 'パリ政治学院', '関西学院大学', 'トリニティ・カレッジ（ダブリン大学）',
    'University of California San Diego, Rady School of Management', '長崎県立鹿町工業高等学校']) assert.equal(api.trimFaculty(v), v);
});

t('LinkedIn の大学名：文の切れ端を大学名にしない（12/22「早稲田大学を経て」・12/23「東京電力（TEPCO）と アーカンソー大学」の実例）', () => {
  const f = api.linkedinUnivFromLines;
  assert.equal(f(['早稲田大学を経て、サンプル社に入社', '教育  上智大学、経済学部 · 2003年 – 2007年']), '上智大学');
  assert.equal(f(['早稲田大学を経て、サンプル社に入社']), '');
  assert.equal(f(['東京電力（TEPCO）と アーカンソー大学、共同研究']), '');
  assert.equal(f(['教育', 'サンプルと テスト大学、共同研究', '上智大学、経済学部 · 2003年 – 2007年']), '上智大学');
  for (const v of ['お茶の水女子大学', 'ものつくり大学', 'Keio University (慶應義塾大学)', 'Niigata University | 新潟大学']) assert.equal(f(['教育', v]), v);
});

t('doda X：読み直した番号は8桁の会員番号で、会社名が食い違わないときだけ使う。空欄だけ埋める', () => {
  const ok = api.acceptDodaxReread;
  assert.equal(ok({ company: '株式会社A' }, { id: 'dodax_00123456', info: { company: '株式会社A', age: '39歳' } }), true);
  assert.equal(ok({ company: '株式会社 A' }, { id: 'dodax_00123456', info: { company: '株式会社A' } }), true);
  assert.equal(ok({ company: '' }, { id: 'dodax_00123456', info: { company: '株式会社B' } }), true);
  assert.equal(ok({ company: '株式会社A' }, { id: 'dodax_00123456', info: { company: '株式会社B' } }), false);
  assert.equal(ok({ company: '株式会社A' }, { id: 'dodax_habc123', info: { company: '株式会社A' } }), false);
  assert.equal(ok({}, null), false);
  assert.equal(JSON.stringify(api.mergeFilledInfo({ company: 'A', age: '' }, { company: 'B', age: '39歳', univ: '東京大学' })), JSON.stringify({ company: 'A', age: '39歳', univ: '東京大学' }));
});

// ── RDS の勤務先（extractBasicInfo を丸ごと動かす。候補者は架空） ──
{
  const whole = name => {
    const i = src.search(new RegExp(`^function ${name}\\(`, 'm'));
    return src.slice(i, src.indexOf('\n}\n', i) + 2);
  };
  const c = vm.createContext({
    console: { log() {}, warn() {} }, getPlatform: () => 'rds',
    document: { querySelectorAll: () => [], querySelector: () => null }, window: { innerWidth: 1400 },
  });
  vm.runInContext(['rdsEmployerByPosition', 'extractBasicInfo', 'isNotCompanyName', 'isLongCompanyName', 'isMessageLine', 'cleanUnivName', 'trimFaculty', 'findRDSDetailPanel']
    .map(whole).join('\n'), c);
  const read = lines => c.extractBasicInfo({ innerText: lines.join('\n') });
  const detail = (co, extra = []) => ['候補者詳細', '会員ID：', 'abc123', '生産技術', '他1職種', '現職', ...extra, `${co}／戦略/経営コンサルタント`,
    '28歳', '600〜650万円', '2社経験', '東京都', 'テスト大学 理工学', 'アピールポイント', '職歴', '株式会社マエ', '学歴', '4年制大学 テスト大学'];
  const list = (co, univ = 'テスト大学 理工学') => ['最終ログイン日：2026/12/03', '28歳', '600〜650万円', '2社経験', '東京都', univ, co, '現職',
    '\t2022/10〜現在（3年10ヶ月）', '株式会社マエ', '\t2020/04〜2022/09（2年6ヶ月）', '経験職種', 'マスマーケティング', '現職'];
  const NAMES = ['株式会社サンプル', '農林中央金庫', '国立大学法人サンプル大学', '学校法人サンプル大学', 'サンプル大学病院', 'サンプル市立高校',
    'サンプル・アンド・カンパニー・インコーポレイテッド・ジャパン', 'Sample Energy of North America Region', 'サンプル製作所営業部', '東京都庁'];

  t('RDS 候補者詳細：「会社名／職種」の会社名を、大学・病院・長い社名でも消さない', () => {
    for (const co of NAMES) {
      const r = read(detail(co));
      assert.deepEqual([r.company, r.univ, r.age], [co, 'テスト大学', '28歳']);
      assert.equal(read(detail(co, ['スカウト履歴あり'])).company, co);
    }
  });
  t('RDS：学歴欄の「○○大学院大学」をそのまま記録する', () => {
    for (const u of ['大学院大学', '北陸先端科学技術大学院大学', 'テスト大学大学院']) {
      assert.equal(read(detail('株式会社サンプル').map(l => l.replace('4年制大学 テスト大学', `大学院 ${u}`))).univ, u);
    }
  });
  t('RDS 検索の一覧：現職のすぐ上を会社名にし、大学名の行や1つ前の勤務先を拾わない', () => {
    for (const co of NAMES) {
      const r = read(list(co));
      assert.deepEqual([r.company, r.univ], [co, 'テスト大学']);
      assert.equal(read(list(co, 'University of Sample')).company, co);
    }
  });
  t('RDS：株式会社の付く長い社名は、これまでどおり短くする', () => {
    assert.equal(read(detail('サンプルグループホールディングス株式会社（2015年よりサンプル不動産株式会社出向中）')).company, 'サンプルグループホールディングス');
  });
  t('RDS：名前になっていない入力・スカウトの本文は会社名にしない。並びが違うときはこれまでの探し方', () => {
    const only = co => detail(co).filter(l => l !== '株式会社マエ');
    assert.equal(read(only('-')).company, '');
    assert.equal(read(only('11')).company, '');
    assert.equal(c.rdsEmployerByPosition(['現職', '株式会社Snow-we.Inc／営業', '30歳']), '');
    assert.equal(c.rdsEmployerByPosition(['30歳', '現職', '2022/10〜現在']), '');
    assert.equal(c.rdsEmployerByPosition(['株式会社サンプル', '現職', '営業']), '');
    assert.equal(read(['株式会社サンプル', '現職', '営業', '30歳']).company, '株式会社サンプル');
    const r = read(['サンプル大学 理学部', '現職', '営業', '30歳']);
    assert.deepEqual([r.company, r.droppedCompany], ['', 'サンプル大学 理学部']); // 消した値は残す
  });
}

// ── LinkedIn：別の人の行を読まない・控えが無くてもテンプレート名を残す（候補者は架空） ──
{
  const whole = name => {
    const i = src.search(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
    return src.slice(i, src.indexOf('\n}\n', i) + 2);
  };
  const line = name => src.match(new RegExp(`^const ${name} = .*$`, 'm'))[0];
  const box = (text, hrefs = [], parent = null) => ({
    innerText: text, parentElement: parent, contains: () => false, closest: () => null,
    getBoundingClientRect: () => ({ top: 200, left: 50, width: 900, height: 150 }),
    querySelector: () => null,
    querySelectorAll: q => (/talent\/profile/.test(q) ? hrefs.map(h => ({ getAttribute: () => h })) : []),
  });
  const intro = '自己紹介の文。'.repeat(12);
  const aged = box(`架空 太郎\n45歳｜サンプル株式会社｜在住経験も\n${intro}`);
  let dialogs = [];
  const make = (platform, extra = {}) => {
    const c = vm.createContext({
      console: { log() {}, warn() {} }, getPlatform: () => platform, URLSearchParams,
      location: { hostname: 'www.linkedin.com', pathname: '/talent/search/profile/AEMAAsampleCandidate', search: '' },
      window: { innerWidth: 1400 }, _cachedCurrentPosition: '', readProfileFeaturesFor: id => ({ _for: id }),
      document: { querySelector: () => null, querySelectorAll: q => (/dialog/.test(q) ? dialogs : /^div, li/.test(q) ? [aged] : []) }, ...extra,
    });
    vm.runInContext(['LINKEDIN_SCHOOL_RE', 'LINKEDIN_NARROW_SCHOOL_RE', 'LINKEDIN_GRAD_RE', 'LINKEDIN_BACHELOR_RE', 'LINKEDIN_UNIV_LEVEL_RE'].map(line).join('\n') + '\n'
      + ['findCandidateCardsByPlatform', 'linkedinRowOf', 'linkedinPendingAtSend', 'findLinkedinDetailPanel', 'findGreenDetailPanel', 'findAMBIDetailPanel', 'getCandidateId', 'extractBasicInfo',
        'rdsEmployerByPosition', 'isNotCompanyName', 'isLongCompanyName', 'isMessageLine', 'cleanUnivName', 'trimFaculty', 'readLinkedinCurrentCompany', 'isSchoolPhrase', 'linkedinUnivFromLines'].map(whole).join('\n'), c);
    return c;
  };
  const li = make('linkedin');

  t('LinkedIn：自己紹介に「45歳」と書いた人の行を、候補者の行とみなさない', () => {
    assert.equal(li.findCandidateCardsByPlatform().length, 0);
    assert.equal(make('mynavi').findCandidateCardsByPlatform().length, 1); // ほかの媒体は今までどおり
  });
  t('LinkedIn：年齢は記録しない', () => {
    assert.equal(li.extractBasicInfo(aged).age, '');
  });
  t('LinkedIn：押したボタンから、1人だけの行をたどる。2人以上入った塊は使わない', () => {
    const row = box('行', ['/talent/profile/AEMAAsampleRow1?project=1', '/talent/profile/AEMAAsampleRow1']);
    assert.equal(li.linkedinRowOf(box('封筒', [], box('途中', [], row))), row);
    const all = box('一覧', ['/talent/profile/AEMAAsampleRow1', '/talent/profile/AEMAAsampleRow2']);
    assert.equal(li.linkedinRowOf(box('ボタン', [], all)), null);
    assert.equal(li.linkedinRowOf(box('ボタン')), null);
  });
  t('LinkedIn：控えが無い送信は、作成中のメッセージの宛先とテンプレート名から控えを作る', () => {
    const snap = { templateRaw: 'カスタム', bodyText: '本文', subject: '件名' };
    dialogs = [];
    assert.equal(li.linkedinPendingAtSend(snap), null);
    dialogs = [box('メッセージを作成\n架空 花子\nEngineer at Sample Motor Corporation\n教育\nテスト大学、工学部 · 2010年 – 2014年')];
    const p = li.linkedinPendingAtSend(snap);
    assert.deepEqual([p.id, p.info.company, p.info.univ, p.info.age, p.templateRaw, p.subject, p.atSend],
      ['linkedin_AEMAAsampleCandidate', 'Sample Motor Corporation', 'テスト大学', '', 'カスタム', '件名', true]);
  });
  t('LinkedIn・ビズリーチ：31文字以上の社名を消さない。文章は消す', () => {
    const co = 'Tokyo Electric Power Company Holdings, Incorporated';
    assert.equal(li.extractBasicInfo(box(`架空 花子\nEngineer at ${co}\n教育\nテスト大学`)).company, co);
    // 職歴の一覧（会社のページへのリンク）から読む画面
    const link = { textContent: co };
    const row = { innerText: 'Engineer 2020年 – 現在', querySelector: () => null, querySelectorAll: () => [link] };
    const card = { ...box('架空 花子\n職歴\n教育\nテスト大学'), querySelector: q => (q === '.experience-card ul' ? { children: [row] } : null) };
    assert.equal(li.extractBasicInfo(card).company, co);
    assert.equal(li.extractBasicInfo(box('架空 花子\nManager, Sample Motor Corporation')).company, 'Sample Motor Corporation');
    const biz = make('bizreach');
    const read = v => biz.extractBasicInfo(box(`38歳\n在籍企業名：${v}\nテスト大学`)).company;
    const mc = 'マッキンゼー・アンド・カンパニー・インコーポレイテッド・ジャパン';
    assert.equal(read(mc), mc);
    assert.equal(read('大手メーカーにて新規事業の立ち上げとグローバル展開を担当しながら海外拠点を統括'), '');
  });
  t('Green：学位の名前を大学名にしない', () => {
    const g = make('green');
    assert.equal(g.extractBasicInfo(box('30歳\n最終学歴\nデータサイエンスとエンジニアリングの学士号大学')).univ, '');
    assert.equal(g.extractBasicInfo(box('30歳\n最終学歴\nテスト工科大学大学')).univ, 'テスト工科大学');
  });
}

console.log(`\n${n} 件 OK`);
