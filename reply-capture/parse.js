// スカウト統計のリポジトリ（Snow-we-hp/- の extension/reply-capture/parse.js、a437678）から写したもの。
// 返信を読む部分は、あちらの返信取り込みの拡張と同じにしておく（直すときは両方を直す）。
// 違いは、送るときの名前（rcCapture）と、どこから送ったか（via）だけ。

// doda X の候補者ページ（やり取りの履歴がある画面）から、返信の記録に必要な情報を読み取る。
// 画面のつくり（クラス名など）に頼らず、表示されている文字（「41歳 (1985/03/05)」「送信（スカウト）」
// 「2026/10/01 13:50」など）を手がかりにするので、見た目が多少変わっても壊れにくい。
// 電話番号・メールアドレス・本文は読まない。
// 送信記録（スカウト管理）の1件に決めるため、履歴のまわりに出ている候補者の情報（会社名など）を短く添える（profileText）。

const DATETIME_RE = /(\d{4}\/\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2})/;
// 「再送信（スカウト）」は「送信（スカウト）」を含むので、先に調べる
const KNOWN_KINDS = ["再送信（スカウト）", "再送信(スカウト)", "送信（スカウト）", "送信(スカウト)", "メッセージ送信",
  "面談申込", "辞退", "応募", "面談確定"];

function captureTextOf(el) {
  return (el.innerText || el.textContent || "").replace(/ /g, " ").trim();
}

// 履歴の1行 → {role: "candidate"|"us", kind, title, at}
function parseHistoryRow(cells, rowText) {
  const at = (rowText.match(DATETIME_RE) || [])[1];
  if (!at) return null;
  const role = /候補者/.test(rowText) ? "candidate" : "us";
  let kind = KNOWN_KINDS.find(k => rowText.includes(k)) || "";
  let title = "";
  if (cells.length >= 5) {
    // No. | 送信者 | 履歴区分 | タイトル | 送信日時
    kind = kind || cells[2];
    title = cells[3];
  } else {
    title = (rowText.split("\n").find(l => /^(Re:|【)/.test(l.trim())) || "").trim();
  }
  return { role, kind: kind.replace("(", "（").replace(")", "）"), title, at: at.replace(/\s+/, " ") };
}

function parseHistory(root) {
  const rows = [];
  root.querySelectorAll("tr").forEach(tr => {
    const cells = Array.from(tr.querySelectorAll("td,th")).map(captureTextOf);
    const r = parseHistoryRow(cells, captureTextOf(tr));
    if (r && r.kind) rows.push(r);
  });
  if (rows.length > 0) return rows;

  // 表（tr）でない画面のとき: 日時の行を区切りにして、その前の数行から送信者・区分を拾う
  const lines = captureTextOf(root).split("\n").map(l => l.trim()).filter(Boolean);
  let buf = [];
  lines.forEach(line => {
    buf.push(line);
    if (DATETIME_RE.test(line)) {
      const text = buf.slice(-6).join("\n");
      const r = parseHistoryRow([], text);
      if (r && r.kind) rows.push(r);
      buf = [];
    }
  });
  return rows;
}

// 履歴の表を含む、候補者1人ぶんの範囲（年齢の表示がある最も内側の要素）。
// 一覧の上に履歴が重なって出る画面でも、一覧のほかの候補者を読まないようにする
function candidateRoot(doc) {
  const AGE_RE = /\d{2}歳\s*[（(]\s*\d{4}\/\d{1,2}\/\d{1,2}/;
  const header = Array.from(doc.querySelectorAll("th,td,div,span")).find(el => captureTextOf(el) === "履歴区分");
  let el = header;
  while (el && el !== doc.body) {
    if (AGE_RE.test(captureTextOf(el))) return el;
    el = el.parentElement;
  }
  return doc.body;
}

// 候補者の情報の文字から、送信記録の会社名と照らし合わせるための部分だけを残す。
// 履歴の行（日時を含む行）・メールアドレス・電話番号・長い文（本文など）は除き、800文字まで
function profileTextOf(text, exclude) {
  const skip = new Set((exclude || []).map(t => t.trim()));
  return String(text || "").split("\n").map(l => l.trim())
    .filter(l => l && l.length <= 60 && !skip.has(l) && !DATETIME_RE.test(l) && !/@/.test(l) &&
      !/\d{2,4}[-‐ー]\d{2,4}[-‐ー]\d{3,4}|\d{10,11}/.test(l) && !KNOWN_KINDS.some(k => l.includes(k)))
    .join("\n").slice(0, 800);
}

// 画面1枚ぶんを読む。履歴が複数ページのときは pages に「何件中の何件目か」が入る
function readCandidatePage(doc, url) {
  const root = candidateRoot(doc);
  const body = captureTextOf(root);
  const ageMatch = body.match(/(\d{2})歳\s*[（(]\s*\d{4}\/\d{1,2}\/\d{1,2}\s*[）)]/);
  const nameLine = body.split("\n").map(l => l.trim()).find(l => /^.{1,20}[（(][ァ-ヶー・\s]+[）)]$/.test(l));
  const pageMatch = body.match(/(\d+)\s*-\s*(\d+)\s*\/\s*(\d+)\s*件/);
  return {
    name: nameLine ? nameLine.replace(/[（(][^）)]*[）)]$/, "").trim() : "",
    age: ageMatch ? ageMatch[1] : "",
    history: parseHistory(root),
    total: pageMatch ? Number(pageMatch[3]) : null, // 履歴の全件数（「1 - 15 / 15 件」の 15）
    candidateId: ((url || "").match(/\d{8}/) || [])[0] || "",
    profileText: profileTextOf(body, Array.from(root.querySelectorAll("tr td, tr th")).map(captureTextOf)),
  };
}

// 履歴（全ページぶん）から、返信の記録に必要な内容をまとめる
function summarizeCandidate(page, history) {
  const toTime = s => new Date(s.replace(/\//g, "-").replace(" ", "T") + ":00").getTime();
  const asc = history.slice().sort((a, b) => toTime(a.at) - toTime(b.at));
  const candidate = asc.filter(r => r.role === "candidate");
  // 最初の返信は「辞退」を除いて数える（以前のスカウトに辞退し、のちの別のスカウトに返信した人は、のちのほうが対象）。
  // 辞退しかなければ辞退を返す（GAS 側で対象外にする）
  const firstReply = candidate.find(r => r.kind !== "辞退") || candidate[0] || null;
  // 「送信（スカウト）」= こちらが送ったスカウト。返信より前に n 回あれば、追送は n - 1 回
  // 「再送信（スカウト）」= システムが数日後に自動で送る再送（追送とは別物。送信者の名前は見ない）
  const before = r => !firstReply || toTime(r.at) <= toTime(firstReply.at);
  const scouts = asc.filter(r => r.role === "us" && /^送信（スカウト）$/.test(r.kind) && before(r));
  const scout = scouts[scouts.length - 1] || null; // 返信のもとになったスカウト（追送ならその追送）
  const resends = asc.filter(r => /^再送信/.test(r.kind) && before(r) && (!scout || toTime(r.at) > toTime(scout.at)));
  const resend = resends[resends.length - 1] || null; // スカウトのあと、返信の前に再送があれば再送経由の返信

  return {
    media: "dodaX",
    name: page.name,
    age: page.age,
    scoutSentAt: scout ? scout.at : "",
    scoutTitle: scout ? scout.title : "",
    firstScoutAt: scouts.length ? scouts[0].at : "",
    scoutCount: scouts.length,
    followupCount: Math.max(scouts.length - 1, 0),
    isFollowup: scouts.length > 1,
    viaResend: !!resend,
    resendAt: resend ? resend.at : "",
    firstReplyKind: firstReply ? firstReply.kind : "",
    firstReplyAt: firstReply ? firstReply.at : "",
    candidateKinds: candidate.map(r => r.kind),
    candidateId: page.candidateId,
    profileText: page.profileText || "",
    // 確認用（氏名・本文は入れない）
    historySummary: asc.map(r => `${r.at} ${r.role === "candidate" ? "候補者" : "こちら"} ${r.kind}`),
  };
}

// 1ページで済む場合（テスト・従来の呼び方）
function parseCandidatePage(doc, url) {
  const page = readCandidatePage(doc, url);
  return summarizeCandidate(page, page.history);
}

if (typeof module !== "undefined") module.exports = { parseCandidatePage, readCandidatePage, summarizeCandidate, parseHistoryRow, profileTextOf };

// スカウトの本文の「【募集ポジション：ライフサイエンスインダストリコンサルタント】」の行から、ポジション名を取り出す（無ければ ""）
function scoutPositionOf(lines) {
  for (const l of lines || []) {
    const m = String(l).match(/募集ポジション\s*[:：]\s*([^】\]\n]+)/);
    if (m) return m[1].trim().slice(0, 100);
  }
  return "";
}
