// スカウト統計のリポジトリ（Snow-we-hp/- の extension/reply-capture/bizreach.js、a437678）から写したもの。
// 返信を読む部分は、あちらの返信取り込みの拡張と同じにしておく（直すときは両方を直す）。
// 違いは、送るときの名前（rcCapture）と、どこから送ったか（via）だけ。

// ビズリーチ: メッセージの画面（左にやり取り、右に職務経歴書）から返信を読み取る。
//
// 画面のつくり（クラス名など）は分からないので、表示されている文字と位置を手がかりにする:
//   - 年齢・生年月日 = 職務経歴書の上の「43歳 1983/04/05」
//   - 氏名・会員ID = 「松谷 光博 / BU03035130」。会社名 = 「在籍企業名」の行（送信記録の会社名と照らし合わせる用）
//   - やり取り = 「10/13 14:54」「09:02」のような時刻ごとに1通。時刻はふきだしの下端にあるので、
//     時刻より上にある文字をその1通とみなす
//   - こちらの送信 = 右寄せのふきだし。左寄せは候補者（本文の文字では見分けない）
//   - 最初のこちらの送信 = スカウト。そのあと返信までのこちらの送信 = 再送（ビズリーチに追送は無い）
// スカウトの日時は、やり取りをいちばん上までスクロールしないと出ないので、読む前に自動で上まで送る。
// 電話番号・メールアドレス・本文は送らない（候補者の情報は会社名の行と、一覧・見出しの「氏名 / 会社名」だけ）。

(function () {
  if (window.__rcBiz) return;

  const AGE_RE = /(\d{2})歳\s*[（(]?\s*(\d{4}\/\d{1,2}\/\d{1,2})/;
  const NAME_ID_RE = /^(.+?)\s*\/\s*(BU\d{5,})$/;
  // 「10/13 14:54」「2025/10/13 14:54」「09:02」「昨日 09:02」
  const TS_RE = /^(?:(?:(\d{4})\/)?(\d{1,2})\/(\d{1,2})\s+|(昨日)\s*)?(\d{1,2}):(\d{2})$/;
  // 日付だけの区切り（「10/13」「2025/10/13」「10月13日(月)」）
  const DAY_RE = /^(?:(\d{4})[\/年])?(\d{1,2})[\/月](\d{1,2})日?\s*(?:[（(].[）)])?$/;

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const text = el => (el.innerText || el.textContent || "").replace(/ /g, " ").trim();
  const visible = el => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
  };
  const pad = n => String(n).padStart(2, "0");
  const fmt = d => `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;

  // ビズリーチのヘッドハンター画面（es-support.jp）か
  function isBizreachSite() {
    return /(^|\.)es-support\.jp$|bizreach/i.test(location.hostname);
  }

  // 候補者のやり取りと職務経歴書が開いている（年齢と会員IDが見える）か
  function isBizreachPage() {
    const t = document.body ? document.body.innerText : "";
    return (isBizreachSite() || /在籍企業名/.test(t)) && AGE_RE.test(t) && /BU\d{5,}/.test(t);
  }

  // 子に要素を持たない（文字だけの）見えている要素
  function leaves(root) {
    return Array.from(root.querySelectorAll("*"))
      .filter(el => el.children.length === 0 && text(el) && visible(el) && !el.closest("#rc-capture-panel,#rc-toast,#rc-batch-panel"));
  }

  // 時刻を Date に。年が無ければ今年（未来になるなら去年）、日付が無ければ区切りの日付か今日
  function toDate(m, dayCtx) {
    const now = new Date();
    let y, mo, d;
    if (m[2]) {
      mo = +m[2]; d = +m[3];
      y = m[1] ? +m[1] : now.getFullYear();
      if (!m[1] && new Date(y, mo - 1, d) > now) y--;
    } else if (m[4]) {
      const t = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
      y = t.getFullYear(); mo = t.getMonth() + 1; d = t.getDate();
    } else if (dayCtx) {
      y = dayCtx.getFullYear(); mo = dayCtx.getMonth() + 1; d = dayCtx.getDate();
    } else {
      y = now.getFullYear(); mo = now.getMonth() + 1; d = now.getDate();
    }
    return new Date(y, mo - 1, d, +m[5], +m[6]);
  }

  // やり取りの欄（時刻がいちばん多く入っている、スクロールできる要素）
  function messagePane() {
    const stamps = leaves(document.body).filter(el => TS_RE.test(text(el)));
    let best = null, bestCount = 0;
    const seen = new Set();
    stamps.forEach(s => {
      for (let el = s.parentElement; el && el !== document.body; el = el.parentElement) {
        if (seen.has(el)) continue;
        seen.add(el);
        const st = getComputedStyle(el);
        if (el.scrollHeight > el.clientHeight + 10 && /(auto|scroll)/.test(st.overflowY)) {
          const n = stamps.filter(x => el.contains(x)).length;
          if (n > bestCount) { best = el; bestCount = n; }
          break;
        }
      }
    });
    return best;
  }

  // いちばん上までスクロールして、古いやり取りを読み込ませる（読み込むたびに高さが増える）
  async function scrollToTop(pane) {
    let same = 0, last = -1;
    for (let i = 0; i < 40 && same < 3; i++) {
      pane.scrollTop = 0;
      pane.dispatchEvent(new Event("scroll", { bubbles: true }));
      await sleep(700);
      const h = pane.scrollHeight;
      same = h === last && pane.scrollTop === 0 ? same + 1 : 0;
      last = h;
    }
  }

  // やり取りを1通ずつに分ける。[{at, role, title, lines}]
  function readMessages(pane) {
    const paneRect = pane.getBoundingClientRect();
    const items = leaves(pane).map(el => ({ el, t: text(el), r: el.getBoundingClientRect() }))
      .sort((a, b) => a.r.top - b.r.top || a.r.left - b.r.left);
    const msgs = [];
    let buf = [], dayCtx = null;
    items.forEach(it => {
      const dm = it.t.match(DAY_RE);
      if (dm && !TS_RE.test(it.t)) {
        const now = new Date();
        let y = dm[1] ? +dm[1] : now.getFullYear();
        if (!dm[1] && new Date(y, +dm[2] - 1, +dm[3]) > now) y--;
        dayCtx = new Date(y, +dm[2] - 1, +dm[3]);
        return;
      }
      const tm = it.t.match(TS_RE);
      if (!tm) { buf.push(it); return; }
      // 時刻より下にある文字は次の1通
      const mine = buf.filter(b => b.r.top < it.r.bottom + 2);
      buf = buf.filter(b => b.r.top >= it.r.bottom + 2);
      if (mine.length === 0) return;
      const lines = mine.map(b => b.t).filter(t => t !== "PT");
      const title = (lines.find(l => /^(re[:：]|【|［|\[|（|\(|#|＃)/i.test(l)) || lines[0] || "").slice(0, 200);
      // どちらが送ったかは、ふきだしの左端の位置だけで見る（候補者は左寄せ、こちらは右寄せ）。
      // 本文の文字は使わない（候補者も「桝井様」「Snow-we.Inc 桝井様」のようにこちらの名前・会社名を書くため）
      const lefts = mine.map(b => b.r.left).sort((a, b) => a - b);
      const left = lefts[Math.floor(lefts.length / 2)];
      const ours = left > paneRect.left + paneRect.width * 0.25;
      msgs.push({ at: toDate(tm, dayCtx), role: ours ? "us" : "candidate", title, lines });
    });
    return msgs.sort((a, b) => a.at - b.at);
  }

  // 職務経歴書の「在籍企業名」の行・学歴と、やり取りの見出し「氏名 / 会社名」（一覧のほかの人の行は入れない）
  function profileText(header) {
    const out = [];
    // 長い行は最後の整理（profileTextOf）で捨てられるので、「/」や空白で短く区切って入れる
    // （「在籍企業名 ノバルティスファーマ株式会社 2006年4月 ~ 現在 ヘルスケア…」が60文字を超え、会社名も大学名も消えていた）
    const add = t => String(t || "").split(/\n|\t| {2,}| \/ |\u3000/).map(x => x.trim()).filter(Boolean)
      .forEach(x => out.push(x.slice(0, 60)));
    // 見出し（「在籍企業名」「学歴 / 学校名」）の行の文字
    const rowOf = re => {
      const label = leaves(document.body).find(el => re.test(text(el)));
      if (!label) return "";
      let row = label.parentElement;
      for (let i = 0; i < 3 && row && re.test(text(row)); i++) row = row.parentElement;
      return row ? text(row) : "";
    };
    add(rowOf(/^在籍企業名$/));
    // 学歴（スカウト管理の大学名と突き合わせるため）。見出しの行、無ければ「学歴」「最終学歴」のあとの数行
    const eduRow = rowOf(/^(最終)?学歴(\s*\/\s*学校名)?$/);
    if (eduRow) add(eduRow);
    else add((document.body.innerText.match(/(?:最終学歴|学歴)[^\n]*(?:\n[^\n]*){0,3}/) || [])[0]);
    if (header) out.push(header);
    return window.__rc && typeof profileTextOf === "function" ? profileTextOf(out.join("\n")) : out.join("\n").slice(0, 800);
  }

  async function read() {
    const body = document.body.innerText;
    const ageM = body.match(AGE_RE);
    const nameLine = leaves(document.body).map(text).find(t => NAME_ID_RE.test(t)) || "";
    const nm = nameLine.match(NAME_ID_RE);
    const pane = messagePane();
    if (pane) await scrollToTop(pane);
    const msgs = pane ? readMessages(pane) : [];
    const name = nm ? nm[1].trim() : "";
    // やり取りの見出し「李 文宇 / 本田技研工業株式会社」から会社名（スカウト管理に送信が無いときに使う）
    const noSpace = t => t.replace(/[\s\u3000]/g, "");
    const header = leaves(document.body).map(text)
      .find(t => name && / \/ /.test(t) && noSpace(t.split(" / ")[0]) === noSpace(name) && !/BU\d{5,}$/.test(t)) || "";
    const firstReply = msgs.find(m => m.role === "candidate") || null;
    const before = m => !firstReply || m.at <= firstReply.at;
    const ours = msgs.filter(m => m.role === "us" && before(m));
    const scout = ours[0] || null;
    const resend = ours.length > 1 ? ours[ours.length - 1] : null;
    // お断りの返信かどうかを GAS で判定するため、候補者の最初の返信（こちらが次に送るまでの分）の文と、
    // こちらが面談の予約の案内を送ったかを渡す（予約の案内を送っていれば前向きな返信）
    const after = firstReply ? msgs.filter(m => m.at >= firstReply.at) : [];
    const nextOurs = after.findIndex(m => m.role === "us");
    const replyText = (nextOurs >= 0 ? after.slice(0, nextOurs) : after).filter(m => m.role === "candidate")
      .map(m => m.lines.join("\n")).join("\n").slice(0, 800);
    const BOOKING_RE = /calendar\.app\.google|calendar\.google\.com\/calendar\/(?:u\/\d+\/)?appointments|timerex|spirinc|calendly|jicoo|meeting schedule|面談(?:の)?(?:日程|予約|日時)|日程(?:の)?調整|ご都合の(?:よい|良い)日/i;
    const bookingSent = after.some(m => m.role === "us" && BOOKING_RE.test(m.lines.join(" ")));
    return {
      replyText: replyText,
      bookingSent: bookingSent,
      media: "bizreach",
      name: name,
      company: header ? header.split(" / ").slice(1).join(" / ").trim() : "",
      age: ageM ? ageM[1] : "",
      scoutSentAt: scout ? fmt(scout.at) : "",
      scoutTitle: scout ? scout.title : "",
      scoutPosition: scout && typeof scoutPositionOf === "function" ? scoutPositionOf(scout.lines) : "",
      firstScoutAt: scout ? fmt(scout.at) : "",
      scoutCount: scout ? 1 : 0,
      followupCount: 0,
      isFollowup: false,
      viaResend: !!resend,
      resendAt: resend ? fmt(resend.at) : "",
      firstReplyKind: firstReply ? "メッセージ" : "",
      firstReplyAt: firstReply ? fmt(firstReply.at) : "",
      candidateKinds: msgs.filter(m => m.role === "candidate").map(() => "メッセージ"),
      candidateId: nm ? nm[2] : "",
      profileText: profileText(header),
      // 確認用（本文は入れない）
      historySummary: msgs.map(m => `${fmt(m.at)} ${m.role === "us" ? "こちら" : "候補者"} ${m.title.slice(0, 40)}`),
      paneFound: !!pane,
    };
  }

  async function capture() {
    if (!window.__rc) return;
    if (!isBizreachPage()) {
      window.__rc.toast("ビズリーチ: 一覧から候補者を開き、右上の「職務経歴書」も開いて（年齢・在籍企業名が見える状態で）から押してください。", "#c0392b");
      return;
    }
    window.__rc.toast("ビズリーチ: やり取りをいちばん上まで読み込んでいます…", "#2a78d6");
    const cap = await read();
    if (!cap.paneFound) {
      window.__rc.toast("やり取りの欄が見つかりませんでした。メッセージ画面（左にやり取り、右に職務経歴書）を開いてから押してください。", "#c0392b");
      return;
    }
    if (!cap.age) {
      window.__rc.toast("年齢が読めませんでした。右上の「職務経歴書」を開いて、年齢・生年月日が見える状態で押してください。", "#c0392b");
      return;
    }
    // 問題が無ければすぐ記録（doda X と同じ）。スカウトや返信が読めないときだけ内容を見せる
    if (window.__rc.problemsOf(cap).length) {
      window.__rc.showPanel(cap, "返信を記録（ビズリーチ）");
      return;
    }
    window.__rc.send(cap);
    window.__rc.toast(`<b>記録しました</b>（${window.__rc.escapeHtml(cap.name || "")}）<br>${window.__rc.escapeHtml(window.__rc.summaryOf(cap))}`);
  }

  // ---- まとめて取り込み: 一覧のいちばん上の人を開き、読み取り → 記録 → 一覧の次の行（無ければやり取りの右上の「>」）で次の人、を最後まで繰り返す ----
  const BATCH_PANEL = "rc-batch-panel";
  let batch = null;

  function cvButton() {
    return leaves(document.body).find(el => text(el) === "職務経歴書");
  }
  // やり取りの見出し（「職務経歴書」ボタンと同じ高さにある「氏名 / 会社名」）
  function cvHeaderEl() {
    const btn = cvButton();
    if (!btn) return null;
    const b = btn.getBoundingClientRect();
    return leaves(document.body).find(el => / \/ /.test(text(el)) && Math.abs(el.getBoundingClientRect().top - b.top) < 40) || null;
  }
  function cvHeader() {
    const h = cvHeaderEl();
    return h ? text(h) : "";
  }
  // 「職務経歴書」ボタンの右にある「>」（次の人）。職務経歴書を開くとその下に隠れるので、
  // やり取りの見出しと同じ枠の中で、文字の無い（または「>」だけの）ボタンに限る（「更新リクエストを選択」などを押さない）
  function nextButton() {
    const btn = cvButton();
    const header = cvHeader();
    if (!btn || !header) return null;
    let box = btn.parentElement;
    while (box && box !== document.body && !text(box).includes(header)) box = box.parentElement;
    if (!box || box === document.body) return null;
    const b = btn.getBoundingClientRect();
    const cands = Array.from(box.querySelectorAll("button,a,[role=button]")).filter(el => {
      if (el.contains(btn) || !/^[>＞›»]?$/.test(text(el))) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.left >= b.right - 2 && Math.abs((r.top + r.bottom) / 2 - (b.top + b.bottom) / 2) < 25;
    });
    if (cands.length === 0) return null;
    return cands.sort((x, y) => y.getBoundingClientRect().right - x.getBoundingClientRect().right)[0];
  }

  // 一覧の行（「氏名 / 会社名」と「Re: 件名」の2行）。上から順
  // 件名の行（「Re: #積極採用中 #コンサル未経験 / アクセンチュアで…」）にも「 / 」が入るので、Re: や記号で始まる行・
  // すぐ前に「Re:」が付いている行は除く
  const isSubjectLine = el => /^(re[:：]|[#＃【（(\[［〔<＜])/i.test(text(el)) ||
    /^re[:：]?$/i.test(text(el.previousElementSibling || document.createElement("i")));
  function listRows() {
    const headerEl = cvHeaderEl();
    return leaves(document.body).filter(el => el !== headerEl && / \/ /.test(text(el)) && !/BU\d{5,}$/.test(text(el)) && !isSubjectLine(el) &&
      el.parentElement && /Re[:：]/.test(text(el.parentElement.parentElement || el.parentElement)))
      .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
  }

  // 会員名が「BU12345678」（名前が出ていない）のはスカウトを辞退した人なので、開かずに飛ばす
  const isDeclinedRow = t => /^BU\d{8}\s*\//.test(t);

  // 一覧で、次に開く人の行の文字（「氏名 / 会社名」）。今の人のすぐ下で、まだ開いていない・辞退でない行。
  // 下に無ければ一覧を下まで送って読み込ませる。一覧は送ると行を描き直すので、要素ではなく文字で返す
  async function nextListRowText(header) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const rows = listRows();
      const cur = rows.find(el => text(el) === header);
      const top = cur ? cur.getBoundingClientRect().top : -Infinity;
      for (const el of rows) {
        const t = text(el);
        if (el.getBoundingClientRect().top <= top + 5 || batch.opened[t]) continue;
        if (isDeclinedRow(t)) { batch.declined[t] = 1; continue; }
        return t;
      }
      if (rows.length === 0) return null;
      rows[rows.length - 1].scrollIntoView({ block: "end" });
      await sleep(2000);
    }
    return null;
  }

  // 一覧の行を文字で探して押す（押す直前に探し直す）。その人のやり取りが開いたら true
  async function openListRow(t) {
    for (let attempt = 0; attempt < 2; attempt++) {
      let el = listRows().find(x => text(x) === t);
      if (!el) return false;
      el.scrollIntoView({ block: "center" });
      await sleep(600);
      el = listRows().find(x => text(x) === t);
      if (!el) return false;
      clickEl(el);
      if (await waitFor(() => cvHeader() === t, 8000)) return true;
    }
    return false;
  }

  function clickEl(el) {
    ["pointerdown", "mousedown", "pointerup", "mouseup", "click"].forEach(type =>
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window })));
  }
  async function waitFor(fn, timeout) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      try { const v = fn(); if (v) return v; } catch (e) { /* まだ */ }
      await sleep(250);
    }
    return null;
  }
  const currentId = () => {
    const l = leaves(document.body).map(text).find(t => NAME_ID_RE.test(t));
    return l ? l.match(NAME_ID_RE)[2] : "";
  };
  const firstListRow = () => listRows().find(el => !isDeclinedRow(text(el))) || null;

  function showBatchPanel(message) {
    let p = document.getElementById(BATCH_PANEL);
    if (!p) {
      p = document.createElement("div");
      p.id = BATCH_PANEL;
      Object.assign(p.style, {
        position: "fixed", left: "24px", bottom: "24px", zIndex: 2147483647, width: "340px", background: "#fff", color: "#222",
        border: "1px solid #ccd", borderRadius: "10px", boxShadow: "0 4px 16px rgba(0,0,0,.25)", padding: "12px 14px",
        fontSize: "13px", lineHeight: "1.6",
      });
      document.body.appendChild(p);
    }
    const b = batch || {};
    const esc = window.__rc.escapeHtml;
    p.innerHTML =
      `<div style="font-weight:bold;font-size:14px;margin-bottom:6px">まとめて取り込み（ビズリーチ）</div>` +
      (b.running ? `<div>実行中… ${b.done || 0} 人目</div>`
        : cvButton() ? `<div>今開いている「${esc(cvHeader().split(" / ")[0])}」さんから下へ順に開いて、返信を記録します。いちばん上からやるときは、一覧のいちばん上の人を開いてから押してください。1人あたり数秒かかります。</div>`
        : `<div>一覧のいちばん上の人から順に開いて、返信を記録します（一覧の次の行を開いて次の人へ）。途中からやるときは、その人を開いてから押してください。1人あたり数秒かかります。</div>`) +
      `<div style="margin-top:6px">記録 <b>${b.sent || 0}</b>・対象外 ${b.skipped ? b.skipped.length : 0}・辞退（BU）で飛ばした ${b.declined ? Object.keys(b.declined).length : 0}・読めなかった ${b.failed ? b.failed.length : 0}</div>` +
      (b.skipped && b.skipped.length ? `<details><summary style="cursor:pointer;color:#555">対象外の人（${b.skipped.length}）</summary>` +
        `<div style="font-size:12px;max-height:140px;overflow:auto">${b.skipped.map(esc).join("<br>")}</div></details>` : "") +
      (b.failed && b.failed.length ? `<details><summary style="cursor:pointer;color:#c0392b">読めなかった人（${b.failed.length}）</summary>` +
        `<div style="font-size:12px;max-height:140px;overflow:auto">${b.failed.map(esc).join("<br>")}</div></details>` : "") +
      (message ? `<div style="margin-top:6px;color:#555">${esc(message)}</div>` : "") +
      `<div style="margin-top:10px;display:flex;gap:8px;justify-content:flex-end">` +
      (b.running ? `<button id="rc-bz-stop" style="padding:6px 14px">停止</button>`
        : `<button id="rc-bz-close" style="padding:6px 14px">閉じる</button>` +
          `<button id="rc-bz-start" style="padding:6px 12px;background:#2a78d6;color:#fff;border:none;border-radius:6px;font-weight:bold">${cvButton() ? "ここから下を全部" : "上から全部"}</button>`) +
      `</div>`;
    const on = (id, fn) => { const x = p.querySelector(id); if (x) x.addEventListener("click", fn); };
    on("#rc-bz-stop", () => { batch.running = false; showBatchPanel("止めました（今の人が終わったところで止まります）"); });
    on("#rc-bz-close", () => p.remove());
    on("#rc-bz-start", () => runBatch());
  }

  async function runBatch() {
    batch = { running: true, done: 0, sent: 0, skipped: [], failed: [], seen: {}, opened: {}, declined: {} };
    showBatchPanel();
    // やり取りが開いていなければ、一覧のいちばん上の人を開く
    if (!cvButton()) {
      const row = firstListRow();
      if (!row) { batch.running = false; showBatchPanel("一覧の行が見つかりませんでした。受信箱の一覧を開いてから押してください。"); return; }
      clickEl(row);
      if (!(await waitFor(cvHeader, 15000))) { batch.running = false; showBatchPanel("やり取りが開きませんでした。"); return; }
    }
    let lastHeader = "";
    while (batch.running) {
      const header = await waitFor(() => { const h = cvHeader(); return h && h !== lastHeader ? h : null; }, 15000);
      if (!header) { batch.running = false; showBatchPanel(lastHeader ? "最後まで終わりました（次の人に進めなくなりました）" : "やり取りの見出しが読めませんでした。"); break; }
      lastHeader = header;
      batch.opened[header] = 1;
      if (isDeclinedRow(header)) {
        batch.declined[header] = 1;
      } else {
        batch.done++;
        showBatchPanel();
        await sleep(800);
        await captureCurrent(header);
      }
      if (!batch.running) break;
      // 次の人: 一覧で今の人のすぐ下の行を押す。一覧で見つからなければ「職務経歴書」の右の「>」
      await sleep(1000 + Math.random() * 1000);
      const nextText = await nextListRowText(header);
      if (nextText) {
        if (!(await openListRow(nextText))) {
          batch.running = false;
          showBatchPanel(`「${nextText}」を開けませんでした。その人を開いてから、もう一度「ここから下を全部」を押すと続きから読みます。`);
          break;
        }
        continue;
      }
      const next = nextButton();
      if (!next || next.disabled || next.getAttribute("aria-disabled") === "true") {
        batch.running = false;
        showBatchPanel("最後まで終わりました");
        break;
      }
      clickEl(next);
    }
  }

  // 読めなかった人を残す（パネルと、シートの「📥 返信取り込み」）。見出しは「氏名 / 会社名」
  function failBiz(header, reason) {
    batch.failed.push(`${header}: ${reason}`);
    const [name, ...rest] = header.split(" / ");
    window.__rc.sendFailure("bizreach", { name: name.trim(), company: rest.join(" / ").trim(), profileText: header }, reason);
  }

  // 開いている人を読み取って記録する（職務経歴書が閉じていれば開く）
  async function captureCurrent(header) {
    const name = header.split(" / ")[0].trim();
    const idBefore = currentId();
    const profileShowsThisPerson = () => {
      const l = leaves(document.body).map(text).find(t => NAME_ID_RE.test(t));
      return l && (l.match(NAME_ID_RE)[1].trim() === name || /^BU\d{5,}$/.test(name)) && AGE_RE.test(document.body.innerText);
    };
    if (!profileShowsThisPerson()) {
      const btn = cvButton();
      if (btn) clickEl(btn.closest("button,a,[role=button]") || btn);
      await waitFor(() => profileShowsThisPerson() || (currentId() && currentId() !== idBefore), 10000);
    }
    if (!profileShowsThisPerson()) { failBiz(header, "職務経歴書（年齢）が開かない"); return; }
    const cap = await read();
    if (!cap.paneFound) { failBiz(header, "やり取りの欄が見つからない"); return; }
    const key = `${cap.candidateId}|${cap.scoutSentAt}|${cap.firstReplyAt}`;
    if (batch.seen[key]) return;
    batch.seen[key] = 1;
    if (window.__rc.problemsOf(cap).length) {
      const reason = !cap.scoutSentAt ? "スカウトの送信が見つからない（候補者から先にメッセージ・読み込み不足）"
        : !cap.firstReplyAt ? "返信なし" : "返信が辞退だけ";
      batch.skipped.push(`${header}: ${reason}`);
      return;
    }
    window.__rc.send(cap);
    batch.sent++;
  }

  window.__rcBiz = { isBizreachSite, isBizreachPage, capture, read,
    showBatchPanel: () => showBatchPanel(), isBatchRunning: () => !!(batch && batch.running) };
})();
