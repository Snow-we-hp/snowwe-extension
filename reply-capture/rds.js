// スカウト統計のリポジトリ（Snow-we-hp/- の extension/reply-capture/rds.js、a437678）から写したもの。
// 返信を読む部分は、あちらの返信取り込みの拡張と同じにしておく（直すときは両方を直す）。
// 違いは、送るときの名前（rcCapture）と、どこから送ったか（via）だけ。

// RDS（リクルートダイレクトスカウト）: リクナビHRTech 採用管理（ats.hrtech.rikunabi.com）の候補者一覧と、
// その上に開くチャットから返信を読み取る。
//
// 画面のつくり（クラス名の末尾は変わることがあるので、前の部分だけで探す）:
//   - 一覧の1行 = 候補者1人（返信があった人だけが出る）。氏名・年齢・会社名（ProfileCard）、応募日（= 返信が来た日）、
//     選考ステータス、右端の吹き出しボタン（チャットを開く）
//   - チャット = 右から出る枠（ChatWithCandidate）。日付の区切り「9月30日(水)」（年は無い）と、
//     右寄せ（rightContainer = こちらの送信）・左寄せ（leftContainer = 候補者）の吹き出し。時刻は吹き出しの横
//   - 最初のこちらの送信 = スカウト（新規か追送かは画面では分からない。GAS 側で日別シートの「再送」チェックから決める）。
//     そのあと返信までのこちらの送信（1行目が「【再送】」）= システムの再送
// 年齢・会社名はチャットに出ないので、一覧の同じ名前の行から取る。
// 本文は送らない（件名＝スカウトの1行目と、一覧の氏名・年齢・会社名・募集ポジションだけ）。

(function () {
  if (window.__rcRds) return;

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const text = el => (el ? (el.innerText || el.textContent || "") : "").replace(/ /g, " ").trim();
  const pad = n => String(n).padStart(2, "0");
  const fmt = d => `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const noSpace = t => String(t || "").replace(/[\s　]/g, "");
  const $ = (root, part) => root.querySelector(`[class*="${part}"]`);
  const $$ = (root, part) => Array.from(root.querySelectorAll(`[class*="${part}"]`));
  // 断りの選考ステータス（一覧の「不合格・辞退の候補者」に入る人）。記録しない
  const DECLINE_RE = /辞退|不合格|見送/;

  function isRdsSite() {
    return /(^|\.)hrtech\.rikunabi\.com$/.test(location.hostname);
  }

  // チャットの枠（開いていなければ null）
  function chatRoot() {
    const el = $(document, "ChatWithCandidate-styles_content-wrapper");
    return el && el.getBoundingClientRect().width > 0 ? el : null;
  }
  const chatName = () => { const r = chatRoot(); return r ? text($(r, "CandidateHeader-styles_candidate-name")) : ""; };
  const isRdsChat = () => isRdsSite() && !!chatRoot() && !!chatName();

  // 一覧の行。[{tr, name, age, company, position, entryDate, status, id}]
  function listRows() {
    return $$(document, "CandidateTable-styles_body-table").filter(tr => tr.tagName === "TR").map(tr => {
      const link = tr.querySelector('[class*="ProfileCard-styles_name"] a');
      const href = link ? link.getAttribute("href") || "" : "";
      return {
        tr,
        name: text($(tr, "ProfileCard-styles_name")),
        age: (text($(tr, "ProfileCard-styles_age")).match(/\d+/) || [""])[0],
        company: text($(tr, "ProfileCard-styles_affiliation")),
        position: text($(tr, "JobCard-styles_title")),
        entryDate: text(tr.querySelector(".entry-date")),
        status: text($(tr, "StateButton-styles_root")),
        id: (href.match(/candidate\/(\d+)/) || [])[1] || "",
      };
    }).filter(r => r.name);
  }
  const rowOf = name => listRows().find(r => noSpace(r.name) === noSpace(name)) || null;

  // チャットのやり取りの欄（スクロールする箱）
  const scrollBox = root => $(root, "styles-module_scrollContainer__") || $(root, "scrollContainer");

  // いちばん上までスクロールして、古いやり取りを読み込ませる（読み込むたびに高さが増える）
  async function scrollToTop(box) {
    let same = 0, last = -1;
    for (let i = 0; i < 30 && same < 2; i++) {
      box.scrollTop = 0;
      box.dispatchEvent(new Event("scroll", { bubbles: true }));
      await sleep(500);
      const h = box.scrollHeight;
      same = h === last ? same + 1 : 0;
      last = h;
    }
  }

  // やり取りを1通ずつに。日付の区切りには年が無いので、いちばん新しい日を今日以前の年にして、
  // そこから前へさかのぼって、月日が増えたら前の年とする。[{at, role, title}]
  function readMessages(root) {
    const items = [];
    let day = null;
    root.querySelectorAll('[class*="styles-module_dateContainer"],[class*="styles-module_rightContainer"],[class*="styles-module_leftContainer"]')
      .forEach(el => {
        const cls = String(el.className);
        if (/dateContainer/.test(cls)) {
          const m = text(el).match(/(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日/);
          if (m) day = { y: m[1] ? +m[1] : null, mo: +m[2], d: +m[3] };
          return;
        }
        const tm = text($(el, "styles-module_time")).match(/(\d{1,2}):(\d{2})/);
        const body = text($(el, "styles-module_messageText"));
        if (!day || !tm) return;
        const lines = body.split("\n").map(l => l.trim()).filter(Boolean);
        items.push({ day, h: +tm[1], mi: +tm[2], role: /rightContainer/.test(cls) ? "us" : "candidate",
          title: (lines[0] || "").slice(0, 200),
          // こちらのスカウトの書き出し（ポジションを決める用）。宛名の行（「〇〇様」）・メール・電話番号の行は入れない
          lead: lines.slice(1).filter(l => !/^.{0,20}様$|@|\d{2,4}[-‐ー]\d{2,4}[-‐ー]\d{3,4}/.test(l)).join("\n").slice(0, 400),
          position: scoutPositionOf(lines) });
      });
    // 年を決める（新しい順にさかのぼる）
    const now = new Date();
    let year = null, next = null;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it.day.y) year = it.day.y;
      else if (year === null) {
        year = now.getFullYear();
        if (new Date(year, it.day.mo - 1, it.day.d) > now) year--;
      } else if (next && (it.day.mo > next.mo || (it.day.mo === next.mo && it.day.d > next.d))) year--;
      next = it.day;
      it.at = new Date(year, it.day.mo - 1, it.day.d, it.h, it.mi);
    }
    return items;
  }

  async function read() {
    const root = chatRoot();
    if (!root) return null;
    const box = scrollBox(root);
    if (box) await scrollToTop(box);
    const name = chatName();
    const row = rowOf(name);
    const msgs = readMessages(root);
    const firstReply = msgs.find(m => m.role === "candidate") || null;
    // 返信より前（同じ分は入れない）のこちらの送信。返信と同じ時刻に右側に出る吹き出しがあるため、
    // 返信と同じ分のものは再送とみなさない
    const ours = msgs.filter(m => m.role === "us" && (!firstReply || m.at < firstReply.at));
    const scout = ours[0] || null;
    // 再送 = スカウトのあとの「【再送】」で始まる送信（無ければスカウトのあとの最後のこちらの送信）
    const after = ours.slice(1);
    const resend = after.filter(m => /^【再送】/.test(m.title)).pop() || after.pop() || null;
    const status = row ? row.status : text($(root, "CandidateHeader-styles_status"));
    return {
      media: "rds",
      name: name,
      company: row ? row.company : "",
      age: row ? row.age : "",
      scoutSentAt: scout ? fmt(scout.at) : "",
      scoutTitle: scout ? scout.title : "",
      // 一覧の「募集ポジション」は実際のスカウトと違うことがあるので、ポジションはスカウトの件名と書き出しから GAS 側で決める
      scoutLead: scout ? scout.lead : "",
      // 本文の「【募集ポジション：〜】」（いちばん確かな手がかり）
      scoutPosition: scout ? scout.position : "",
      firstScoutAt: scout ? fmt(scout.at) : "",
      scoutCount: scout ? 1 : 0,
      // 追送かどうかは画面から分からない（GAS 側で日別シートの「再送」チェックから決める）
      followupCount: 0,
      isFollowup: false,
      viaResend: !!resend,
      resendAt: resend ? fmt(resend.at) : "",
      firstReplyKind: firstReply ? (DECLINE_RE.test(status) ? "辞退" : "メッセージ") : "",
      firstReplyAt: firstReply ? fmt(firstReply.at) : "",
      candidateKinds: msgs.filter(m => m.role === "candidate").map(() => (DECLINE_RE.test(status) ? "辞退" : "メッセージ")),
      candidateId: row ? row.id : "",
      // 送信記録と突き合わせる用（会社名）。募集ポジション（RDS の求人名）は候補者の会社名と取り違えるので入れない
      profileText: (row ? `${row.name} ${row.age}歳 ${row.company}` : name).slice(0, 800),
      // 確認用（本文は入れない）
      historySummary: msgs.map(m => `${fmt(m.at)} ${m.role === "us" ? "こちら" : "候補者"} ${m.title.slice(0, 40)}`),
      rowFound: !!row,
    };
  }

  function strip(cap) {
    const { rowFound, ...rest } = cap;
    return rest;
  }

  async function capture() {
    if (!window.__rc) return;
    if (!isRdsChat()) {
      window.__rc.toast("RDS: 候補者一覧で、右端の吹き出しボタンからチャットを開いてから押してください。", "#c0392b");
      return;
    }
    const cap = await read();
    if (!cap.rowFound) {
      window.__rc.toast("RDS: 一覧にこの人の行が見つからず、年齢が読めませんでした。候補者一覧の上でチャットを開いてから押してください。", "#c0392b");
      return;
    }
    if (window.__rc.problemsOf(cap).length) {
      window.__rc.showPanel(strip(cap), "返信を記録（RDS）");
      return;
    }
    window.__rc.send(strip(cap));
    window.__rc.toast(`<b>記録しました</b>（${window.__rc.escapeHtml(cap.name || "")}）<br>${window.__rc.escapeHtml(window.__rc.summaryOf(cap))}`);
  }

  // ---- まとめて取り込み: 一覧の行を上から順に、チャットを開く → 読み取り → 記録 → 閉じる。ページの最後まで行ったら次のページへ ----
  const BATCH_PANEL = "rc-batch-panel";
  let batch = null;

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

  const chatButtonOf = tr => {
    const cell = $(tr, "CandidateTableRecords-styles_mail-cell");
    return cell ? cell.querySelector("button") : null;
  };
  function closeChat() {
    const btn = $(document, "Drawer-styles_close-button");
    if (btn) clickEl(btn);
  }
  // ページ送りの「>」（最後のページでは押せない）
  function nextPageButton() {
    const ol = $(document, "PagingArea-styles_actions");
    if (!ol) return null;
    const last = ol.lastElementChild;
    return last && /pushable/.test(String(last.className)) && last.querySelector("img") ? last : null;
  }
  const countText = () => { const a = $(document, "PagingArea-styles_paging-area"); return a ? text(a.querySelector(".count-area")) : ""; };

  // 表示切り替え: 選考中・入社予定を入れ、不合格・辞退を外す（辞退の人は記録しない）
  async function setFilters() {
    const want = { "選考中の候補者": true, "入社予定の候補者": true, "不合格・辞退の候補者": false };
    let changed = false;
    for (const id of Object.keys(want)) {
      const input = document.getElementById(id);
      if (input && input.checked !== want[id]) {
        clickEl(input.closest("label") || input);
        changed = true;
        await sleep(1500);
      }
    }
    if (changed) await sleep(2000);
  }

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
      `<div style="font-weight:bold;font-size:14px;margin-bottom:6px">まとめて取り込み（RDS）</div>` +
      (b.running ? `<div>実行中… ${b.done || 0} 人目（${esc(countText())}）</div>`
        : `<div>一覧の上から順にチャットを開いて、返信を記録します（最後のページまで）。表示切り替えは「選考中」「入社予定」にして、` +
          `「不合格・辞退」は外します。1人あたり数秒かかります。</div>`) +
      `<div style="margin-top:6px">記録 <b>${b.sent || 0}</b>・対象外 ${b.skipped ? b.skipped.length : 0}・読めなかった ${b.failed ? b.failed.length : 0}</div>` +
      (b.skipped && b.skipped.length ? `<details><summary style="cursor:pointer;color:#555">対象外の人（${b.skipped.length}）</summary>` +
        `<div style="font-size:12px;max-height:140px;overflow:auto">${b.skipped.map(esc).join("<br>")}</div></details>` : "") +
      (b.failed && b.failed.length ? `<details><summary style="cursor:pointer;color:#c0392b">読めなかった人（${b.failed.length}）</summary>` +
        `<div style="font-size:12px;max-height:140px;overflow:auto">${b.failed.map(esc).join("<br>")}</div></details>` : "") +
      (message ? `<div style="margin-top:6px;color:#555">${esc(message)}</div>` : "") +
      `<div style="margin-top:10px;display:flex;gap:8px;justify-content:flex-end">` +
      (b.running ? `<button id="rc-rds-stop" style="padding:6px 14px">停止</button>`
        : `<button id="rc-rds-close" style="padding:6px 14px">閉じる</button>` +
          `<button id="rc-rds-start" style="padding:6px 12px;background:#2a78d6;color:#fff;border:none;border-radius:6px;font-weight:bold">上から全部</button>`) +
      `</div>`;
    const on = (id, fn) => { const x = p.querySelector(id); if (x) x.addEventListener("click", fn); };
    on("#rc-rds-stop", () => { batch.running = false; showBatchPanel("止めました（今の人が終わったところで止まります）"); });
    on("#rc-rds-close", () => p.remove());
    on("#rc-rds-start", () => runBatch());
  }

  async function runBatch() {
    batch = { running: true, done: 0, sent: 0, skipped: [], failed: [], seen: {} };
    showBatchPanel();
    if (chatRoot()) { closeChat(); await waitFor(() => !chatRoot(), 5000); }
    await setFilters();
    if (!(await waitFor(() => listRows().length, 15000))) {
      batch.running = false;
      showBatchPanel("一覧の行が見つかりませんでした。候補者一覧を開いてから押してください。");
      return;
    }
    while (batch.running) {
      const rows = listRows();
      for (let i = 0; i < rows.length && batch.running; i++) {
        // 行は描き直されることがあるので、名前で探し直す
        const r = listRows().find(x => x.name === rows[i].name && x.id === rows[i].id);
        if (!r) continue;
        const label = `${r.name}（${r.age}歳・${r.company}）`;
        if (batch.seen[r.id || r.name]) continue;
        batch.seen[r.id || r.name] = 1;
        if (DECLINE_RE.test(r.status)) { batch.skipped.push(`${label}: ${r.status}`); continue; }
        batch.done++;
        showBatchPanel();
        await captureRow(r, label);
        if (chatRoot()) { closeChat(); await waitFor(() => !chatRoot(), 8000); }
        await sleep(800 + Math.random() * 800);
      }
      if (!batch.running) break;
      const next = nextPageButton();
      if (!next) { batch.running = false; showBatchPanel("最後まで終わりました"); break; }
      const before = countText();
      clickEl(next);
      if (!(await waitFor(() => countText() !== before && listRows().length, 15000))) {
        batch.running = false;
        showBatchPanel("次のページが開きませんでした。");
        break;
      }
      window.scrollTo(0, 0);
      await sleep(1000);
    }
  }

  // 読めなかった人を残す（パネルと、シートの「📥 返信取り込み」）
  function failRds(r, label, reason) {
    batch.failed.push(`${label}: ${reason}`);
    window.__rc.sendFailure("rds", { name: r.name, age: r.age, company: r.company, profileText: `${r.name} ${r.age}歳 ${r.company}` }, reason);
  }

  async function captureRow(r, label) {
    const btn = chatButtonOf(r.tr);
    if (!btn) { failRds(r, label, "チャットのボタンが見つからない"); return; }
    r.tr.scrollIntoView({ block: "center" });
    await sleep(300);
    clickEl(btn);
    const opened = await waitFor(() => noSpace(chatName()) === noSpace(r.name) && $(chatRoot(), "styles-module_time"), 15000);
    if (!opened) { failRds(r, label, "チャットが開かない"); return; }
    await sleep(500);
    const cap = await read();
    if (!cap || !cap.rowFound) { failRds(r, label, "一覧の行が読めない"); return; }
    if (window.__rc.problemsOf(cap).length) {
      const reason = !cap.scoutSentAt ? "スカウトの送信が見つからない" : !cap.firstReplyAt ? "返信なし" : "辞退";
      batch.skipped.push(`${label}: ${reason}`);
      return;
    }
    window.__rc.send(strip(cap));
    batch.sent++;
  }

  window.__rcRds = { isRdsSite, isRdsChat, capture, read,
    showBatchPanel: () => showBatchPanel(), isBatchRunning: () => !!(batch && batch.running) };
})();
