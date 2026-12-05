// LinkedIn Recruiter で「いま開いている候補者1人分」のプロフィールだけを読む。
//
// なぜ専用の処理が要るか:
// 以前は LinkedIn 用の読み取りが無く、ページ全体（main）の文字をそのまま読んでいた。
// LinkedIn Recruiter の検索画面は「左に検索結果の一覧・右に開いた候補者の詳細」の
// 2列で、ページ全体を先頭から読むと左の一覧（「フィルターを表示」や別の候補者の
// 名前・肩書き）が先に来る。実際に、Kota Imai さん（Amazon）を開いて生成したのに、
// AI に渡ったのは一覧の先頭の Divya Kotireddy さん（Senior Software Engineer）の
// 行だった。読み取り量の上限で、開いている候補者の職歴まで届いていなかった。
//
// ここでは右の詳細パネル（職歴の一覧 .experience-card を含む塊）を探し、
// その中の「見出し（名前・肩書き）・概要・職歴・教育・スキル・資格・語学」だけを残す。
// メモ・メッセージ履歴・プロジェクト（Recruiter の候補者管理）・似た候補者などは捨てる。

// 残す見出し。日本語UIと英語UIの両方
const LINKEDIN_KEEP_HEADINGS = [
  '概要', '自己紹介', 'About', 'Summary',
  '職歴', '経歴', 'Experience', 'Work experience',
  '教育', '学歴', 'Education',
  'スキル', 'Skills',
  '資格', '認定', 'ライセンスと認定', '資格・認定', 'Licenses & certifications', 'Licenses and certifications', 'Certifications',
  '語学', '言語', 'Languages',
  '受賞', '受賞歴', 'Honors & awards', 'Honors and awards',
  '出版物', 'Publications',
  '特許', 'Patents',
];
// 捨てる見出し（Recruiter の管理画面や、本人以外の情報）
const LINKEDIN_DROP_HEADINGS = [
  'メモ', 'Notes',
  'メッセージ', 'Messages', 'InMail',
  'プロジェクト', 'Projects', 'パイプライン', 'Pipeline',
  '履歴', 'History', 'アクティビティ', '活動', 'Activity',
  '添付ファイル', 'Attachments', '評価', 'Feedback', 'フィードバック',
  'タグ', 'Tags', 'リマインダー', 'Reminders',
  '似た候補者', '類似', 'Similar', 'People also viewed', 'こちらもおすすめ',
  '推薦', 'Recommendations', '興味・関心', 'Interests',
  'ボランティア', 'Volunteer', 'Volunteering',
  '連絡先', 'Contact', 'Contact info', '連絡先情報',
];

function _normHeading(line) {
  return String(line || '').replace(/[\s　]+/g, ' ').trim().replace(/\s*\(\d+\)$/, '').replace(/\s*（\d+）$/, '');
}
function _headingKind(line) {
  const h = _normHeading(line);
  if (!h || h.length > 40) return '';
  const eq = list => list.some(x => x.toLowerCase() === h.toLowerCase());
  if (eq(LINKEDIN_KEEP_HEADINGS)) return 'keep';
  if (eq(LINKEDIN_DROP_HEADINGS)) return 'drop';
  return '';
}

// 詳細パネルの文字から、残す部分だけを取り出す（画面に依存しない、テストできる部分）。
// 先頭の見出しより前（名前・肩書き・所在地）は、最大12行まで残す
function pickLinkedinProfileSections(text, maxChars) {
  const lines = String(text || '').split('\n').map(l => l.replace(/[ \t　]+/g, ' ').trim()).filter(Boolean);
  const firstHeading = lines.findIndex(l => _headingKind(l));
  if (firstHeading < 0) return lines.join('\n').slice(0, maxChars || 2500);
  const out = lines.slice(0, Math.min(firstHeading, 12));
  let keeping = false;
  for (let i = firstHeading; i < lines.length; i++) {
    const kind = _headingKind(lines[i]);
    if (kind) { keeping = kind === 'keep'; if (keeping) out.push('', `【${_normHeading(lines[i])}】`); continue; }
    if (!keeping) continue;
    // 画面の操作ボタンの文字は要らない
    if (/^(さらに表示|もっと見る|すべて表示|一部を表示|Show (all|more|less)|See (all|more|less)|…さらに表示)/i.test(lines[i])) continue;
    out.push(lines[i]);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, maxChars || 2500);
}

// 一覧（検索結果）であることの印。ここを含む塊まで広げると、別の候補者が混ざる
function _looksLikeResultList(el) {
  try {
    const t = el.innerText || '';
    if (/フィルターを表示|フィルターを非表示|Show filters|Hide filters/.test(t)) return true;
    const ids = new Set();
    el.querySelectorAll('a[href*="/talent/profile/"]').forEach(a => {
      const m = (a.getAttribute('href') || '').match(/\/talent\/profile\/([^/?#]+)/);
      if (m) ids.add(m[1]);
    });
    if (ids.size >= 3) return true;
    if (el.querySelectorAll('[data-test-component="message-icon-btn"]').length >= 2) return true;
  } catch (_) {}
  return false;
}

function _isVisible(el) {
  try { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; } catch (_) { return false; }
}

// 起点から上にたどり、一覧を含まない一番大きい塊を返す
function _growToProfileRoot(start) {
  let best = start;
  for (let p = start.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    if (_looksLikeResultList(p)) break;
    best = p;
  }
  return best;
}

// いま開いている候補者のプロフィールの入れ物。見つからなければ null（推測で一覧を読まない）
function findLinkedinProfileRoot() {
  if (typeof document === 'undefined') return null;
  try {
    // 1. 職歴の一覧（.experience-card）。メッセージ作成画面の宛先プロフィール
    //    （.recipient-profile）でも同じ部品が使われている（保存したHTMLで確認済み）
    const cards = [...document.querySelectorAll('.experience-card, .education-card, .skills-card')].filter(_isVisible);
    if (cards.length) {
      // 一覧の行の中にある場合は使わない（一覧の行は職歴の要約だけで、この部品は無い想定だが念のため）
      const usable = cards.filter(c => !_looksLikeResultList(c));
      if (usable.length) return _growToProfileRoot(usable[0]);
    }
    const recipient = document.querySelector('.recipient-profile');
    if (recipient && _isVisible(recipient)) return recipient;
    // 2. 「職歴」「Experience」の見出し（h1〜h3）。一覧の行の「職歴」はラベルで見出しではない
    for (const h of document.querySelectorAll('h1, h2, h3')) {
      if (!_isVisible(h)) continue;
      const k = _normHeading(h.innerText || h.textContent);
      if (!/^(職歴|経歴|Experience)$/i.test(k)) continue;
      if (_looksLikeResultList(h.parentElement || h)) continue;
      return _growToProfileRoot(h);
    }
  } catch (_) {}
  return null;
}

// 開いている候補者のプロフィール本文。読めないときは空文字（呼び出し側で
// 「候補者を開いてください」と出す。一覧の文字で代用しない）
function extractLinkedinProfileText(maxChars) {
  const root = findLinkedinProfileRoot();
  if (!root) return '';
  return pickLinkedinProfileSections(root.innerText || root.textContent || '', maxChars);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    pickLinkedinProfileSections, findLinkedinProfileRoot, extractLinkedinProfileText,
    _looksLikeResultList, _headingKind,
  };
}
