// パーソナライズ文の生成で、AI が「作れません」と答えたときに、その断りの文を
// パーソナライズ文として画面に出さないための判定。
//
// 実機で、求人（3DCGアーティスト）を渡したところ経歴と合わず、AI が
// 「プロフィール情報に3DCGアーティスト職に関連する実績の記載がないため作成できません」
// と返し、それがそのままパーソナライズ文の欄に入っていた。気づかずにスカウト本文へ
// 貼ると、候補者にその文が届いてしまう。
//
// 生成の指示で「作れないときは【生成不可】で始めて理由を書く」と決めておき、
// それでも AI が普通の文で断ってきた場合に備えて、断りの言い回しでも判定する。

const PERSONALIZE_SKIP_MARK = '【生成不可】';

// 断りの言い回し。パーソナライズ文（候補者の経歴を褒める1文）には出てこない語に限る
const PERSONALIZE_REFUSAL_PATTERNS = [
  /作成できません/, /作成いたしかねます/, /作成しかねます/, /作成することができません/,
  /生成できません/, /お作りできません/, /書くことができません/,
  /記載がない(ため|ので)/, /記載が(見当たらない|見当たりません|ありません)/, /記載されていない(ため|ので)/,
  /情報が(不足|足りない|足りません|ありません|見当たりません)/,
  /(プロフィール|経歴)(情報)?(が|を)(確認|取得)できない/,
  /申し訳(ありません|ございません)/,
  /できかねます/,
  /^(I'm sorry|I cannot|I can't|Unfortunately)/i,
];

// 戻り値: { ok: true, text } か { ok: false, reason }
function checkPersonalizedLine(raw) {
  const text = String(raw || '').trim();
  if (!text) return { ok: false, reason: 'AIの返事が空でした' };
  if (text.startsWith(PERSONALIZE_SKIP_MARK)) {
    const reason = text.slice(PERSONALIZE_SKIP_MARK.length).replace(/^[\s:：、。]+/, '').trim();
    return { ok: false, reason: reason || '求人と経歴が合わないか、プロフィールの情報が足りません' };
  }
  if (PERSONALIZE_REFUSAL_PATTERNS.some(re => re.test(text))) {
    return { ok: false, reason: text.slice(0, 120) };
  }
  return { ok: true, text };
}

// 画面に出す説明。エンジニアでない人が読んで、次に何をすればよいか分かる書き方にする。
// パーソナライズ文は経歴だけから作る（求人は渡さない）ので、作れない理由は
// 「経歴が読めていない・書かれていない」のどちらか
function describePersonalizeSkip(reason) {
  return 'この候補者のプロフィールから、パーソナライズ文を作れませんでした。'
    + `\nAIの説明: ${reason}`
    + '\n候補者のプロフィール（職歴・学歴・スキル）が画面に開いているかを確かめて、もう一度押してください。'
    + '\n開いていても出る場合は、プロフィールに職歴がほとんど書かれていない人です。文は手で書いてください。';
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { PERSONALIZE_SKIP_MARK, checkPersonalizedLine, describePersonalizeSkip };
}
