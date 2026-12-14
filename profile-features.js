// profile-features.js — 送信したスカウトの候補者の特徴（特徴量）を、画面の文章から取り出す
//
// ■ なぜ必要か
// 「どんな人に送ると返信が来やすいか」「どう送ると返信が来やすいか」を調べるため。
// 拡張機能は送信のとき、候補者の画面（詳細パネル）の文章をすでに読んでいるが、
// これまでは会社名・大学・年齢しか記録しておらず、最終ログイン・年収・希望職種などは
// 画面で読んでも捨てていた。
//
// ■ 何を残すか（個人情報を増やさない）
// 文章そのものは残さない。区分・数値・決まった分類に直したものだけを残す。
//   ・年収は帯（「700〜899」万円）、在籍年数・マネジメント人数も帯
//   ・希望／経験の業種・職種は、下の分類表（INDUSTRY_CATEGORIES / JOB_CATEGORIES）の名前だけ
//   ・性別は読まない・残さない（採用で性別によって扱いを変えることにつながるため）
//   ・件名は、宛名（「〇〇様」）を伏せてから残す
// 読めなかった項目は missing に名前を入れる。媒体が画面を変えて読めなくなったことに気づくため。
//
// ■ 画面に触らない
// ここの関数は文字列を受け取って値を返すだけ（画面・通信には触らない）。
// content.js（送信の記録）と background.js（保存の送り直し）から使い、
// node のテスト（tools/test_profile_features.mjs）からも読み込めるよう、最後に module.exports を置く。
//
// ■ 項目を足す・読み方を変えるとき
// PROFILE_FEATURES_VERSION を上げる（集計の側で、版ごとに読み方の違いを見分けられるように）。

const PROFILE_FEATURES_VERSION = '2';

// 項目名として使われる見出し。値を集めるときに、次の見出しが来たらそこで止める
const PF_LABELS = [
  '年齢', '性別', '現住所', '住所', '居住地', '会員番号',
  '年収', '現年収', '現在の年収', '直近の年収', '希望年収',
  '経験社数', '転職回数', '最終ログイン', '最終ログイン日', '最終ログイン日時',
  '学歴', '学歴 / 学校名', '学歴/学校名', '最終学歴', '職務要約', '職務経歴', '職歴', '直近の職務経歴', 'スキル', '資格', '語学', '言語', '英語', 'TOEIC',
  '経験職種', '経験業種', '経験業界', '希望職種', '希望業種', '希望業界', '希望勤務地', '希望条件',
  'マネジメント経験', 'マネジメント', '転職理由', '自己PR', '在籍企業', '在籍企業名', '現職', '前職',
  '転職意向', '転職希望時期', '希望時期', 'スカウト希望', '興味がある働き方',
];

// 業種の分類（上から順に見て、当てはまるものを全部付ける）
const INDUSTRY_CATEGORIES = [
  ['コンサル', /コンサル|シンクタンク/],
  ['IT・通信', /(?:^|[^A-Za-z])IT(?![A-Za-z])|インターネット|Web|ウェブ|ソフトウェア|SaaS|情報処理|情報サービス|通信|SIer|システムインテグ/i],
  ['金融', /金融|銀行|証券|保険|アセット|投資|ファンド|リース|クレジット|信託/],
  ['医療・製薬', /医療|製薬|医薬|ヘルスケア|病院|バイオ|医療機器/],
  ['メーカー', /メーカー|製造|電機|電子|機械|自動車|化学|素材|鉄鋼|半導体|食品|消費財|精密/],
  ['商社', /商社/],
  ['不動産・建設', /不動産|建設|建築|住宅|ゼネコン|デベロッパー/],
  ['広告・メディア', /広告|メディア|出版|放送|マスコミ|エンタメ/],
  ['小売・サービス', /小売|流通|外食|サービス業|ホテル|旅行|物流|運輸|鉄道|航空/],
  ['官公庁・公益', /官公庁|公務|自治体|省庁|公社|公益|エネルギー|電力|ガス/],
  ['人材', /人材/],
];

// 職種の分類
const JOB_CATEGORIES = [
  ['コンサルタント', /コンサル/],
  ['営業', /営業|セールス|アカウントマネ|渉外|フィールドセールス|インサイドセールス/],
  ['企画・マーケ', /マーケ|商品企画|サービス企画|広報|宣伝|プロモーション|ブランド/],
  ['経営企画・事業開発', /経営企画|事業企画|事業開発|新規事業|経営戦略|M&A|アライアンス/],
  ['PM・PMO', /(?:^|[^A-Za-z])PMO?(?![A-Za-z])|プロジェクトマネ|プロジェクトリーダー/],
  ['ITエンジニア・SE', /エンジニア|(?:^|[^A-Za-z])SE(?![A-Za-z])|システム|プログラマ|インフラ|ネットワーク|データ|セキュリティ|アーキテクト|クラウド|(?:^|[^A-Za-z])IT(?![A-Za-z])|ERP|SAP/i],
  ['研究・技術', /研究|技術|設計|R&D|開発職/],
  ['生産・品質・購買', /生産|製造|品質|購買|調達|SCM|サプライチェーン|物流/],
  ['財務・経理', /財務|経理|会計|税務|FP&A|(?:^|[^A-Za-z])IR(?![A-Za-z])|監査/],
  ['人事・総務・法務', /人事|総務|法務|労務|採用|知財|コンプライアンス/],
  ['事務・アシスタント', /事務|アシスタント|秘書/],
];

const PF_INCOME_BANDS = [[500, '〜499'], [700, '500〜699'], [900, '700〜899'], [1200, '900〜1199'], [Infinity, '1200〜']];
const PF_TENURE_BANDS = [[12, '〜1年'], [36, '1〜3年'], [60, '3〜5年'], [120, '5〜10年'], [Infinity, '10年〜']];
// ビズリーチの区分（「5人以下」「6〜10人」…）に合わせる。範囲・「以上」「以下」は書いてある数で決める
const PF_MGMT_BANDS = [[6, '〜5名'], [11, '6〜10名'], [51, '11〜50名'], [Infinity, '51名〜']];
const PF_TOEIC_BANDS = [[600, '〜599'], [800, '600〜799'], [Infinity, '800〜']];

const PF_FEATURE_KEYS = [
  'last_login_days', 'income_band', 'experienced_companies', 'current_tenure',
  'desired_industries', 'desired_jobs', 'experienced_industries', 'experienced_jobs',
  'management', 'english', 'education',
];

function pfBand(value, bands) {
  for (const [upper, label] of bands) if (value < upper) return label;
  return null;
}

// 全角英数・全角記号を半角にそろえ、波線のゆれを「〜」にまとめる
function pfNormalize(text) {
  let t = String(text || '');
  try { t = t.normalize('NFKC'); } catch (_) {}
  return t.replace(/[~～〜]/g, '〜').replace(/\r/g, '');
}

function pfLines(text) {
  return pfNormalize(text).split('\n').map(l => l.trim()).filter(Boolean);
}

function pfEscape(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const PF_LABEL_LINE_RE = new RegExp(
  `^(?:${[...PF_LABELS].sort((a, b) => b.length - a.length).map(pfEscape).join('|')})(?:[（(][^）)]*[）)])?\\s*[:：]?\\s*$`);
// 「最終ログイン 1週間以内」のように、見出しと値が同じ行にある行。前の見出しの値はここで終わる。
// 「英語」「TOEIC」は語学の欄の値（「英語 ビジネスレベル」）にも出てくるので、ここでは見出しとみなさない
const PF_LABEL_START_RE = new RegExp(
  `^(?:${PF_LABELS.filter(l => !['英語', 'TOEIC'].includes(l)).sort((a, b) => b.length - a.length).map(pfEscape).join('|')})(?:[（(][^）)]*[）)])?(?:\\s*[:：]|\\s)`);

/**
 * 見出しの後ろの値を取り出す。
 *   「経験職種：法人営業」のように同じ行にあればその行の残り、
 *   「経験職種」の次の行から値が続く形なら、次の見出しが来るまでの行（maxLines 行まで）。
 * 見出しが複数回出てくるときは（「希望条件」の中の「希望職種」など）、値の取れた最初のものを使う。
 */
function pfValuesAfter(lines, labels, maxLines = 4) {
  const re = new RegExp(`^(?:${labels.map(pfEscape).join('|')})(?:[（(][^）)]*[）)])?\\s*[:：]?\\s*(.*)$`);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(re);
    if (!m) continue;
    const rest = (m[1] || '').trim();
    if (rest) return [rest];
    const out = [];
    for (let j = i + 1; j < lines.length && out.length < maxLines; j++) {
      if (PF_LABEL_LINE_RE.test(lines[j]) || PF_LABEL_START_RE.test(lines[j])) break;
      out.push(lines[j]);
    }
    if (out.length) return out;
  }
  return [];
}

// 値を区切って分類の名前にする。分類に当たらない値は「その他」（値そのものは残さない）
function pfCategorize(values, table) {
  const out = [];
  // 「経営 / 経営企画・経営戦略」のような「大分類 / 小分類」の行は、分類に当たった部分だけを使う
  // （大分類の「経営」「管理」だけが当たらずに「その他」になるのを防ぐ）
  const keep = v => {
    const segs = v.split(/[/／]/).map(x => x.trim()).filter(Boolean);
    if (segs.length < 2) return [v];
    const hit = segs.filter(x => table.some(([, re]) => re.test(x)));
    return hit.length ? hit : segs;
  };
  const parts = values
    .flatMap(keep)
    .flatMap(v => v.split(/[、,，/／|｜]|\s{2,}/))
    .map(v => v.trim())
    .filter(v => v.length >= 2)
    // 「3年」「5年以上」のような年数だけの値、見出しそのものは分類しない
    .filter(v => !/^[\d.]+\s*(?:年|ヶ月|か月|カ月)/.test(v) && !PF_LABEL_LINE_RE.test(v))
    .slice(0, 12);
  for (const v of parts) {
    const hits = table.filter(([, re]) => re.test(v)).map(([name]) => name);
    for (const h of (hits.length ? hits : ['その他'])) if (!out.includes(h)) out.push(h);
  }
  return out.length ? out : null;
}

const PF_DAY_MS = 24 * 60 * 60 * 1000;

const PF_RELATIVE_TIME_RE = /^(?:本日|今日|昨日|オンライン|\d+\s*(?:分|時間|日|週間?|(?:か|ヶ|ケ|カ)\s*月|年)\s*(?:前|以内|以上前))$/;

/** 最終ログインからの日数。「2026/12/10」「3日前」「1週間以内」「本日」などを読む */
function pfLastLoginDays(lines, now) {
  const candidates = [];
  lines.forEach((l, i) => {
    if (/ログイン/.test(l) && !/降順|昇順|並び替え|ログインして|ログインしてください/.test(l)) {
      candidates.push(l);
      if (lines[i + 1] && !PF_LABEL_LINE_RE.test(lines[i + 1])) candidates.push(`${l} ${lines[i + 1]}`);
    }
  });
  // ビズリーチの詳細パネルの上の行：会員番号（BU…）のすぐ後ろに、見出しなしで「5分前」（時計の印＝最終ログイン）。
  // 「7分前更新」はレジュメの更新なので読まない
  const idx = lines.findIndex(l => /^BU\d{5,}$/.test(l));
  if (idx >= 0) {
    for (const l of lines.slice(idx + 1, idx + 5)) {
      if (/更新/.test(l)) continue;
      if (PF_RELATIVE_TIME_RE.test(l)) { candidates.push(`ログイン ${l}`); break; }
    }
  }
  const nowDate = new Date(now);
  for (const c of candidates) {
    let m = c.match(/(\d{4})\s*[/年.-]\s*(\d{1,2})\s*[/月.-]\s*(\d{1,2})/);
    if (m) {
      const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
      const days = Math.floor((nowDate - d) / PF_DAY_MS);
      if (days >= 0 && days < 3650) return days;
    }
    m = c.match(/(?:^|[^\d/])(\d{1,2})\s*[/月]\s*(\d{1,2})日?(?!\s*[/\d])/);
    if (m && !/\d{4}/.test(c)) {
      let d = new Date(nowDate.getFullYear(), Number(m[1]) - 1, Number(m[2]));
      if (d - nowDate > PF_DAY_MS) d = new Date(nowDate.getFullYear() - 1, Number(m[1]) - 1, Number(m[2]));
      const days = Math.floor((nowDate - d) / PF_DAY_MS);
      if (days >= 0 && days < 400) return days;
    }
    if (/本日|今日|オンライン|\d+\s*(?:分|時間)\s*(?:前|以内)/.test(c)) return 0;
    if (/昨日/.test(c)) return 1;
    if ((m = c.match(/(\d+)\s*日\s*(?:前|以内)/))) return Number(m[1]);
    if ((m = c.match(/(\d+)\s*週間?\s*(?:前|以内)/))) return Number(m[1]) * 7;
    if ((m = c.match(/(\d+)\s*(?:か|ヶ|ケ|カ)\s*月\s*(?:前|以内)/))) return Number(m[1]) * 30;
    if ((m = c.match(/(\d+)\s*年\s*(?:前|以上)/))) return Number(m[1]) * 365;
  }
  return null;
}

/** 今の年収（万円）を帯にする。希望年収は読まない。範囲のときは下限 */
function pfIncomeBand(lines) {
  const num = '(\\d{1,2},\\d{3}|\\d{3,4})';
  const re = new RegExp(`^(?:現年収|現在の年収|直近の年収|年収)(?:[（(][^）)]*[）)])?\\s*[:：]?\\s*(?:約)?\\s*${num}`);
  const parse = s => Number(String(s).replace(/,/g, ''));
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/希望/.test(l)) continue;
    let m = l.match(re);
    // 「年収」の次の行に金額がある形
    if (!m && /^(?:現年収|現在の年収|直近の年収|年収)\s*[:：]?\s*$/.test(l) && lines[i + 1]) {
      m = lines[i + 1].match(new RegExp(`^(?:約)?\\s*${num}`));
    }
    if (!m) continue;
    const v = parse(m[1]);
    if (v > 0 && v < 10000) return pfBand(v, PF_INCOME_BANDS);
  }
  // ビズリーチの詳細パネルの上の行（「40歳 / 性別 / 地域 / 1,250〜1,500万円 / BU…」）は見出しなしで今の年収。
  // 希望年収は「希望年収」の見出しの下にあるので、会員番号（BU…）より上の行だけを見る
  const idx = lines.findIndex(l => /^BU\d{5,}$/.test(l));
  if (idx >= 0) {
    for (const l of lines.slice(Math.max(0, idx - 6), idx)) {
      const m = l.match(new RegExp(`^(?:約)?\\s*${num}\\s*(?:〜\\s*${num}\\s*)?万円(?:以上|以下|未満)?$`));
      if (m) { const v = parse(m[1]); if (v > 0 && v < 10000) return pfBand(v, PF_INCOME_BANDS); }
    }
  }
  return null;
}

/** 経験社数（転職回数があれば +1）。「転職経験なし」は1社 */
function pfExperiencedCompanies(text) {
  let m = text.match(/経験社数\s*[:：]?\s*(\d{1,2})/);
  if (m) return Number(m[1]);
  m = text.match(/転職回数\s*[:：]?\s*(\d{1,2})/);
  if (m) return Number(m[1]) + 1;
  if (/転職回数\s*[:：]?\s*(?:転職経験)?なし|転職経験なし|転職経験\s*[:：]?\s*なし/.test(text)) return 1;
  return null;
}

/** 今の会社の在籍年数（「2019年4月〜現在」から数える）を帯にする */
function pfCurrentTenure(text, now) {
  const m = text.match(/(\d{4})\s*[年/.]\s*(\d{1,2})\s*月?\s*〜\s*(?:現在|在籍中|就業中)/);
  if (!m) return null;
  const d = new Date(now);
  const months = (d.getFullYear() - Number(m[1])) * 12 + (d.getMonth() + 1 - Number(m[2]));
  if (months < 0 || months > 600) return null;
  return pfBand(months, PF_TENURE_BANDS);
}

/** マネジメント経験（あり・なし）と人数の帯 */
function pfManagement(lines, text) {
  const vals = pfValuesAfter(lines, ['マネジメント経験', 'マネジメント'], 2).join(' ');
  const src = vals || '';
  const people = (src || text).match(/(?:マネジメント[^\n]{0,15}?)?(\d{1,4})\s*(?:名|人)/);
  if (src) {
    if (/なし|無し|ない|未経験/.test(src)) return { management: 'なし', size: null };
    if (people) return { management: 'あり', size: pfBand(Number(people[1]), PF_MGMT_BANDS) };
    if (/あり|有|経験/.test(src)) return { management: 'あり', size: null };
  }
  const inText = text.match(/マネジメント(?:経験|人数)[^\n]{0,15}?(\d{1,4})\s*(?:名|人)/);
  if (inText) return { management: 'あり', size: pfBand(Number(inText[1]), PF_MGMT_BANDS) };
  return { management: null, size: null };
}

/** 英語：TOEIC の点数の帯、無ければ語学の欄の程度 */
function pfEnglish(lines, text) {
  const m = text.match(/TOEIC[^\d\n]{0,8}(\d{3})/i);
  if (m) {
    const v = Number(m[1]);
    if (v >= 10 && v <= 990) return `TOEIC ${pfBand(v, PF_TOEIC_BANDS)}`;
  }
  const vals = pfValuesAfter(lines, ['語学', '英語'], 3).join(' ');
  if (!vals) return null;
  if (/ネイティブ|母国語/.test(vals)) return 'ネイティブ';
  if (/ビジネス|上級|流暢|堪能/.test(vals)) return 'ビジネス';
  if (/日常会話|中級/.test(vals)) return '日常会話';
  if (/初級|基礎|簡単|挨拶/.test(vals)) return '基礎';
  if (/なし|無し/.test(vals)) return 'なし';
  return null;
}

/** 最終学歴の区分。学歴の欄を見て、無ければ記録している大学名から */
function pfEducation(lines, univ) {
  const vals = pfValuesAfter(lines, ['学歴 / 学校名', '学歴/学校名', '最終学歴', '学歴'], 3).join(' ');
  const classify = s => {
    if (/大学院|修士|博士|MBA|Master|PhD|Ph\.D/i.test(s)) return '大学院';
    if (/短期大学|短大|専門学校|高等専門学校|高専/.test(s)) return '短大・専門・高専';
    if (/大学|University|College|学部/i.test(s)) return '大学';
    if (/高校|高等学校/.test(s)) return '高校';
    return null;
  };
  return classify(vals) || classify(pfNormalize(univ || ''));
}

// ビズリーチの詳細パネルの上の行（会員番号 BU… の後ろ、見出しなし）：
//   時計の印「5分前」＝最終ログイン、封筒の印「2通」＝その人が受け取ったスカウトの数、
//   書類の印「7分前更新」＝職務経歴書の最終更新
const PF_BIZREACH_ID_RE = /^BU\d{5,}$/;
// ビズリーチだけで読める項目（他の媒体では読めなくても missing に入れない）
const PF_BIZREACH_KEYS = ['received_scouts', 'resume_updated_days'];

function pfBizreachHeader(lines, now) {
  const idx = lines.findIndex(l => PF_BIZREACH_ID_RE.test(l));
  if (idx < 0) return null;
  const out = { received_scouts: null, resume_updated_days: null };
  for (const l of lines.slice(idx + 1, idx + 5)) {
    let m;
    if (out.received_scouts === null && (m = l.match(/^(\d{1,4})\s*通$/))) out.received_scouts = Number(m[1]);
    else if (out.resume_updated_days === null && /更新$/.test(l)) {
      out.resume_updated_days = pfLastLoginDays([`ログイン ${l.replace(/\s*更新$/, '')}`], now);
    }
  }
  return out;
}

/**
 * 画面の文章から特徴量を取り出す。
 * @param {string} text 候補者の画面（カード・詳細パネル）の文章
 * @param {{ now?: number, univ?: string }} opts
 */
function extractProfileFeatures(text, opts = {}) {
  const now = opts.now || Date.now();
  const lines = pfLines(text);
  const flat = lines.join('\n');
  const mgmt = pfManagement(lines, flat);
  const f = {
    last_login_days: pfLastLoginDays(lines, now),
    income_band: pfIncomeBand(lines),
    experienced_companies: pfExperiencedCompanies(flat),
    current_tenure: pfCurrentTenure(flat, now),
    desired_industries: pfCategorize(pfValuesAfter(lines, ['希望業種', '希望業界']), INDUSTRY_CATEGORIES),
    desired_jobs: pfCategorize(pfValuesAfter(lines, ['希望職種']), JOB_CATEGORIES),
    experienced_industries: pfCategorize(pfValuesAfter(lines, ['経験業種', '経験業界']), INDUSTRY_CATEGORIES),
    experienced_jobs: pfCategorize(pfValuesAfter(lines, ['経験職種']), JOB_CATEGORIES),
    management: mgmt.management,
    management_size: mgmt.size,
    english: pfEnglish(lines, flat),
    education: pfEducation(lines, opts.univ),
  };
  const biz = pfBizreachHeader(lines, now);
  let keys = PF_FEATURE_KEYS;
  if (biz) {
    Object.assign(f, biz);
    // ビズリーチの画面には経験社数が無い（職務経歴から数えると部署の異動を数え違える）ので、読めなくて当然として扱う
    keys = [...PF_FEATURE_KEYS.filter(k => k !== 'experienced_companies'), ...PF_BIZREACH_KEYS];
  }
  f.missing = keys.filter(k => f[k] === null || f[k] === undefined);
  return f;
}

/** ポジション名から、そのポジションの職種の分類（コンサルの求人なので「コンサルタント」は必ず付く） */
function positionJobCategories(positionName) {
  const p = pfNormalize(positionName || '').replace(/^[^）)｜|]{1,12}[）)｜|]/, '');
  if (!p.trim()) return [];
  const hits = JOB_CATEGORIES.filter(([, re]) => re.test(p)).map(([name]) => name);
  return ['コンサルタント', ...hits.filter(h => h !== 'コンサルタント')];
}

/**
 * 希望とポジションが合っているか。
 *   match   … 希望の業種・職種にコンサルが入っている
 *   partial … コンサルは入っていないが、ポジションの職種（IT・財務など）と希望職種が重なる
 *   none    … どちらも重ならない
 *   null    … 希望が読めない
 */
function desireMatch(features, positionName) {
  const jobs = (features && features.desired_jobs) || [];
  const inds = (features && features.desired_industries) || [];
  if (!jobs.length && !inds.length) return null;
  if (jobs.includes('コンサルタント') || inds.includes('コンサル')) return 'match';
  const pos = positionJobCategories(positionName).filter(c => c !== 'コンサルタント');
  if (!pos.length && !positionName) return null;
  return jobs.some(j => pos.includes(j)) ? 'partial' : 'none';
}

/** 件名の宛名を伏せる（「山田様」「山田 太郎様」→「〇〇様」、名前が分かればそれも） */
function maskSubject(subject, name) {
  let s = pfNormalize(subject || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const parts = String(name || '').split(/[\s　]+/).filter(p => p.length >= 2);
  for (const p of [String(name || '').trim(), ...parts].filter(Boolean)) s = s.split(p).join('〇〇');
  s = s.replace(/[^\s、。,!！?？【】「」『』()（）]{1,12}\s?[^\s、。,!！?？【】「」『』()（）]{0,8}様/g, '〇〇様');
  return s.slice(0, 150);
}

/**
 * 送信の通信の中身から件名を取り出す（本文を取り出すのと同じく、送ったものそのものが一番確か）。
 * キーの名前に subject / title / 件名 を含む、短めの文字列を件名とみなす。
 */
function extractSubjectFromBody(body) {
  let found = '';
  const walk = (v, key) => {
    if (found) return;
    if (typeof v === 'string') {
      if (/subject|件名|mail_?title|message_?title|scout_?title|^title$/i.test(key || '')
        && v.trim().length >= 2 && v.length <= 200 && !/\n.*\n/.test(v)) found = v.trim();
      else if (/^[[{]/.test(v.trim())) { try { walk(JSON.parse(v), key); } catch (_) {} }
      return;
    }
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k);
  };
  try { walk(JSON.parse(String(body || '')), ''); } catch (_) {
    try { walk(Object.fromEntries(new URLSearchParams(String(body || ''))), ''); } catch (_) {}
  }
  return found;
}

/**
 * 記録に入れる形にする。ポジションとの一致・件名を足し、候補者の取り違え防止用の印（_for）を外す。
 * features が無くても件名だけは残す。どちらも無ければ null（記録に何も足さない）
 */
function buildFeaturesRecord(features, { positionName = '', subject = '', name = '' } = {}) {
  const masked = maskSubject(subject, name);
  if (!features && !masked) return null;
  const { _for, ...f } = features || { missing: PF_FEATURE_KEYS.slice() };
  if (features) f.desire_match = desireMatch(features, positionName);
  if (masked) f.subject = masked;
  return f;
}

// ── 保存（background.js）：Supabase にまだ列が無いときの送り直し ──
// 新しい版の拡張が届くのと、Supabase に列を足すのと、どちらが先になっても送信の記録が消えないように、
// 「その列が無い」と断られたら、足した列を外して送り直す。
const NEW_SCOUT_COLUMNS = ['features', 'features_version'];

function isMissingScoutColumnError(status, bodyText) {
  if (status !== 400) return false;
  const t = String(bodyText || '');
  return /PGRST204/.test(t) || NEW_SCOUT_COLUMNS.some(c => t.includes(`'${c}'`) || t.includes(`"${c}"`));
}

function stripNewScoutColumns(data) {
  const out = { ...(data || {}) };
  for (const c of NEW_SCOUT_COLUMNS) delete out[c];
  return out;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    PROFILE_FEATURES_VERSION, INDUSTRY_CATEGORIES, JOB_CATEGORIES, PF_FEATURE_KEYS, PF_BIZREACH_KEYS,
    extractProfileFeatures, positionJobCategories, desireMatch, maskSubject, extractSubjectFromBody,
    buildFeaturesRecord, isMissingScoutColumnError, stripNewScoutColumns,
    pfValuesAfter, pfLines, pfLastLoginDays,
  };
}
