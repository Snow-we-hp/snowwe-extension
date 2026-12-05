// 会社の Google アカウント（@snow-we.jp）から担当者名を決める。
// 担当者名を手で選ぶと、ほかの人の名前を選んだまま送ってしまうことがある
// （実例: こうじの PC で「たけと」が選ばれていて、10/15〜11/9 のこうじの送信がたけとの記録になっていた）。
// ログインしていれば、メールアドレスの @ の前の最初のローマ字（例: taichi.endo → taichi）で名前を決め、手では変えられなくする。
// background.js（importScripts）と popup.html（<script>）から読み込む。

const STAFF_ACCOUNT_DOMAIN = '@snow-we.jp';

// @ の前の最初のローマ字 → 担当者名（popup.html の担当者名の選択肢と同じ書き方）
const STAFF_BY_ACCOUNT_NAME = {
  taketo: 'たけと',
  yuki: 'ゆうき', yuuki: 'ゆうき',
  taichi: 'たいち',
  reishiro: 'れいしろう', reishirou: 'れいしろう',
  koji: 'こうじ', kouji: 'こうじ', kojiro: 'こうじ', koujiro: 'こうじ', kojirou: 'こうじ', koujirou: 'こうじ',
  kokona: 'ここな',
};

// 一覧に無い人（新しく入った人）は、@ の前の最初のローマ字をひらがなにして担当者名にする（例: kokona → ここな）。
// 一覧への追加を待たずに、ログインした日から自分の名前で記録されるようにするため。
// 人ではない共用アドレスでは決めない
const SHARED_ACCOUNT_NAMES = new Set([
  'info', 'recruit', 'saiyo', 'saiyou', 'admin', 'support', 'contact', 'hr', 'noreply', 'no', 'sales', 'office', 'team', 'test',
]);
const ROMAJI_KANA = {
  kya: 'きゃ', kyu: 'きゅ', kyo: 'きょ', sha: 'しゃ', shu: 'しゅ', sho: 'しょ', she: 'しぇ', shi: 'し',
  cha: 'ちゃ', chu: 'ちゅ', cho: 'ちょ', che: 'ちぇ', chi: 'ち', tsu: 'つ', nya: 'にゃ', nyu: 'にゅ', nyo: 'にょ',
  hya: 'ひゃ', hyu: 'ひゅ', hyo: 'ひょ', mya: 'みゃ', myu: 'みゅ', myo: 'みょ', rya: 'りゃ', ryu: 'りゅ', ryo: 'りょ',
  gya: 'ぎゃ', gyu: 'ぎゅ', gyo: 'ぎょ', bya: 'びゃ', byu: 'びゅ', byo: 'びょ', pya: 'ぴゃ', pyu: 'ぴゅ', pyo: 'ぴょ',
  sya: 'しゃ', syu: 'しゅ', syo: 'しょ', tya: 'ちゃ', tyu: 'ちゅ', tyo: 'ちょ', jya: 'じゃ', jyu: 'じゅ', jyo: 'じょ',
  ja: 'じゃ', ju: 'じゅ', jo: 'じょ', je: 'じぇ', ji: 'じ', fu: 'ふ', si: 'し', ti: 'ち', tu: 'つ', hu: 'ふ', zi: 'じ', di: 'ぢ', du: 'づ',
  ka: 'か', ki: 'き', ku: 'く', ke: 'け', ko: 'こ', sa: 'さ', su: 'す', se: 'せ', so: 'そ',
  ta: 'た', te: 'て', to: 'と', na: 'な', ni: 'に', nu: 'ぬ', ne: 'ね', no: 'の',
  ha: 'は', hi: 'ひ', he: 'へ', ho: 'ほ', ma: 'ま', mi: 'み', mu: 'む', me: 'め', mo: 'も',
  ya: 'や', yu: 'ゆ', yo: 'よ', ra: 'ら', ri: 'り', ru: 'る', re: 'れ', ro: 'ろ', wa: 'わ', wo: 'を',
  ga: 'が', gi: 'ぎ', gu: 'ぐ', ge: 'げ', go: 'ご', za: 'ざ', zu: 'ず', ze: 'ぜ', zo: 'ぞ',
  da: 'だ', de: 'で', do: 'ど', ba: 'ば', bi: 'び', bu: 'ぶ', be: 'べ', bo: 'ぼ',
  pa: 'ぱ', pi: 'ぴ', pu: 'ぷ', pe: 'ぺ', po: 'ぽ', a: 'あ', i: 'い', u: 'う', e: 'え', o: 'お',
};

// ローマ字（ヘボン式・訓令式）をひらがなに。読めない綴りが混じっていたら ''（名前を決めずに手で選んでもらう）
function romajiToHiragana(word) {
  const w = String(word || '').toLowerCase();
  if (!/^[a-z]{2,20}$/.test(w)) return '';
  let out = '';
  for (let i = 0; i < w.length;) {
    const c = w[i], next = w[i + 1];
    if (c === 'n' && (next === undefined || next === "'" || (!'aiueoy'.includes(next)))) {
      out += 'ん'; i += (next === 'n' && !'aiueoy'.includes(w[i + 2] || '')) ? 2 : 1; continue;
    }
    if (next === c && !'aiueon'.includes(c)) { out += 'っ'; i++; continue; }
    if (c === 't' && next === 'c') { out += 'っ'; i++; continue; }
    let hit = '';
    for (const len of [3, 2, 1]) {
      const k = w.slice(i, i + len);
      if (ROMAJI_KANA[k]) { hit = k; break; }
    }
    if (!hit) return '';
    out += ROMAJI_KANA[hit];
    i += hit.length;
  }
  return out;
}

// メールアドレスから担当者名。会社のアカウントでない・だれか分からないときは ''
function staffNameFromEmail(email) {
  if (typeof email !== 'string' || !email.toLowerCase().endsWith(STAFF_ACCOUNT_DOMAIN)) return '';
  const first = email.split('@')[0].toLowerCase().split(/[._\-+]/)[0];
  if (STAFF_BY_ACCOUNT_NAME[first]) return STAFF_BY_ACCOUNT_NAME[first];
  if (SHARED_ACCOUNT_NAMES.has(first)) return '';
  return romajiToHiragana(first);
}

// 保存している設定（chrome.storage.local の gasSettings・recruiterName）を、アカウントから決めた名前に合わせるときの書き込み内容。
// 合わせる必要が無ければ null
function recruiterFixFor(email, gasSettings, recruiterName) {
  const name = staffNameFromEmail(email);
  if (!name) return null;
  const gas = gasSettings || {};
  if (gas.recruiter === name && recruiterName === name) return null;
  return {
    gasSettings: { ...gas, recruiter: name },
    recruiterName: name,
    // 前に選ばれていた名前（違っていたときの確認用）
    recruiterBeforeAccount: gas.recruiter || recruiterName || '',
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { STAFF_BY_ACCOUNT_NAME, staffNameFromEmail, recruiterFixFor, romajiToHiragana };
}
