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
  'RECORD_DEDUPE_MS', 'SAME_SEND_EVENT_MS', 'needsCandidateRecheck', 'dodaxHeaderBasics', 'PREFECTURES', 'residenceFromPanelText', 'prefectureTokenIn', 'HEADER_BLOCK_MAX_CHARS', 'residenceNearAge', 'positionFromScoutBody', 'POSITION_FIRMS', 'firmOfPosition', 'templateConflictsWithBody', 'NOT_SEND_REQUESTS'];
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
  assert.ok(src.includes('recordScoutSent(candidateId, info, templateName, bodyText, fallbackPosition, { forceNew });'));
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

console.log(`\n${n} 件 OK`);
