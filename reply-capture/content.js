// スカウト統計のリポジトリ（Snow-we-hp/- の extension/reply-capture/content.js、a437678）から写したもの。
// 返信を読む部分は、あちらの返信取り込みの拡張と同じにしておく（直すときは両方を直す）。
// 違いは、送るときの名前（rcCapture）と、どこから送ったか（via）だけ。

// やり取りの履歴がある候補者ページに「返信を記録」ボタンを出す。
// 押すと読み取って、問題が無ければすぐ受け付ける（右下に数秒だけ通知）。送信は拡張の裏側（background.js）が行うので待たなくてよい。
// スカウトの日時が読めない・返信が無い・辞退だけ、のときだけ確認画面を出す。

(function () {
  if (window.__rcLoaded) return; // 二重に読み込まれたとき
  window.__rcLoaded = true;
  const BTN_ID = "rc-capture-button";
  const PANEL_ID = "rc-capture-panel";

  function isHistoryPage() {
    const t = document.body ? document.body.innerText : "";
    return /履歴区分/.test(t) && /送信[（(]スカウト[）)]|メッセージ送信|面談申込/.test(t);
  }

  const isBizPage = () => !!(window.__rcBiz && window.__rcBiz.isBizreachPage());
  const isRdsPage = () => !!(window.__rcRds && window.__rcRds.isRdsChat());

  function ensureButton() {
    const exists = document.getElementById(BTN_ID);
    if (!isHistoryPage() && !isBizPage() && !isRdsPage()) {
      if (exists) exists.remove();
      return;
    }
    if (exists) return;
    const btn = document.createElement("button");
    btn.id = BTN_ID;
    btn.textContent = "返信を記録";
    Object.assign(btn.style, {
      position: "fixed", right: "24px", bottom: "24px", zIndex: 2147483646, padding: "12px 20px",
      background: "#2a78d6", color: "#fff", border: "none", borderRadius: "8px", fontSize: "15px",
      fontWeight: "bold", boxShadow: "0 2px 8px rgba(0,0,0,.25)", cursor: "pointer",
    });
    btn.addEventListener("click", () => (isBizPage() ? window.__rcBiz.capture() : isRdsPage() ? window.__rcRds.capture() : quickCapture()));
    document.body.appendChild(btn);
  }

  function row(label, value, warn) {
    const v = value || "（読み取れませんでした）";
    return `<tr><th style="text-align:left;padding:4px 8px;color:#555;white-space:nowrap">${label}</th>` +
      `<td style="padding:4px 8px;${!value && warn ? "color:#c0392b;font-weight:bold" : ""}">${escapeHtml(v)}</td></tr>`;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function problemsOf(cap) {
    const onlyDecline = cap.candidateKinds.length > 0 && cap.candidateKinds.every(k => k === "辞退");
    const problems = [];
    if (!cap.scoutSentAt) problems.push("スカウトを送った日時が見つかりません。履歴が複数ページなら、最後のページを開いてから押してください。");
    if (!cap.firstReplyAt) problems.push("候補者からの返信が見つかりません。");
    if (onlyDecline) problems.push("返信が「辞退」だけなので、送っても追加されません。");
    return problems;
  }

  function summaryOf(cap) {
    const md = s => s.replace(/^\d{4}\//, "");
    return `${cap.age}歳／${md(cap.scoutSentAt)} ${cap.followupCount ? `追送${cap.followupCount}回目` : "新規"}` +
      `${cap.viaResend ? ` → ${md(cap.resendAt)} 再送` : ""}／${cap.firstReplyKind} ${md(cap.firstReplyAt)}`;
  }

  // 送るのは記録に要る項目だけ（確認用の履歴などは送らない）。送信は background.js が裏で行う
  function send(cap) {
    const { historySummary, templateHint, paneFound, ...payload } = cap;
    chrome.runtime.sendMessage({ type: "rcCapture", capture: { ...payload, via: payload.via || "button" } });
  }

  function toast(html, color) {
    const old = document.getElementById("rc-toast");
    if (old) old.remove();
    const t = document.createElement("div");
    t.id = "rc-toast";
    Object.assign(t.style, {
      position: "fixed", right: "24px", bottom: "84px", zIndex: 2147483647, maxWidth: "460px", background: color || "#1e8449",
      color: "#fff", borderRadius: "8px", padding: "10px 14px", fontSize: "13px", lineHeight: "1.5",
      boxShadow: "0 4px 12px rgba(0,0,0,.25)", cursor: "pointer",
    });
    t.innerHTML = html;
    t.addEventListener("click", () => t.remove());
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 5000);
  }

  // ワンクリックで記録。問題があるときだけ確認画面を出す
  let lastKey = "", lastAt = 0;
  // 履歴が複数ページのとき: ページごとに押してもらい、同じ人（氏名・年齢）の履歴を合わせる。
  // 全件そろうまでは送らない（追送の回数・最初のスカウトが古いページにあるため）
  const PAGES_KEY = "rc-history-pages";
  function loadPages() {
    try { return JSON.parse(sessionStorage.getItem(PAGES_KEY) || "null"); } catch (e) { return window.__rcPages || null; }
  }
  function savePages(v) {
    window.__rcPages = v;
    try { v ? sessionStorage.setItem(PAGES_KEY, JSON.stringify(v)) : sessionStorage.removeItem(PAGES_KEY); } catch (e) { /* 使えなければメモリだけ */ }
  }
  function collectHistory() {
    const page = readCandidatePage(document, location.href);
    const key = `${page.name}|${page.age}`;
    let saved = loadPages();
    if (!saved || saved.key !== key) saved = { key, rows: {} };
    page.history.forEach(r => { saved.rows[`${r.at}|${r.role}|${r.kind}|${r.title}`] = r; });
    const rows = Object.values(saved.rows);
    if (page.total && rows.length < page.total) {
      savePages(saved);
      return { page, rows, missing: page.total - rows.length };
    }
    savePages(null);
    return { page, rows, missing: 0 };
  }

  function quickCapture() {
    const { page, rows, missing } = collectHistory();
    if (missing) {
      toast(`履歴 ${page.total} 件のうち ${rows.length} 件を読みました。<br>残りのページ（${missing} 件）を開いて、もう一度押してください。`, "#2a78d6");
      return;
    }
    const cap = summarizeCandidate(page, rows);
    if (problemsOf(cap).length) return showPanel(cap);
    // 同じ人を続けて押したとき（30秒以内）は二重に送らない
    const key = `${cap.age}|${cap.scoutSentAt}|${cap.firstReplyAt}`;
    if (key === lastKey && Date.now() - lastAt < 30000) {
      toast(`この人はさっき記録しました<br>${escapeHtml(summaryOf(cap))}`, "#555");
      return;
    }
    lastKey = key;
    lastAt = Date.now();
    send(cap);
    toast(`<b>記録しました</b>（${escapeHtml(cap.name || "")}）<br>${escapeHtml(summaryOf(cap))}`);
  }

  function showPanel(given, heading) {
    const old = document.getElementById(PANEL_ID);
    if (old) old.remove();
    const cap = given && given.media ? given : parseCandidatePage(document, location.href);
    const problems = problemsOf(cap);

    const panel = document.createElement("div");
    panel.id = PANEL_ID;
    Object.assign(panel.style, {
      position: "fixed", right: "24px", bottom: "84px", zIndex: 2147483647, width: "420px", maxHeight: "70vh",
      overflow: "auto", background: "#fff", color: "#222", border: "1px solid #ccd", borderRadius: "10px",
      boxShadow: "0 4px 16px rgba(0,0,0,.25)", padding: "14px", fontSize: "13px", lineHeight: "1.5",
    });
    panel.innerHTML =
      `<div style="font-weight:bold;font-size:15px;margin-bottom:8px">${escapeHtml(heading || "返信を記録（doda X）")}</div>` +
      `<table style="border-collapse:collapse;width:100%">` +
      row("氏名", cap.name) + row("年齢", cap.age ? `${cap.age}歳` : "", true) +
      row("スカウト送信", cap.scoutSentAt ? cap.scoutSentAt + (cap.followupCount
        ? `（追送${cap.followupCount}回目。最初のスカウト ${cap.firstScoutAt}）` : "（新規）") : "", true) +
      row("再送", cap.viaResend ? `${cap.resendAt}（システムの自動再送。返信は再送経由）` : "なし") +
      row("件名", cap.scoutTitle) + row("最初の返信", cap.firstReplyAt ? `${cap.firstReplyKind}（${cap.firstReplyAt}）` : "", true) +
      `</table>` +
      (problems.length ? `<div style="margin-top:8px;color:#c0392b">${problems.map(escapeHtml).join("<br>")}</div>` : "") +
      `<details style="margin-top:8px"><summary style="cursor:pointer;color:#555">読み取った履歴（${cap.historySummary.length}件）</summary>` +
      `<div style="font-family:monospace;font-size:12px;white-space:pre-wrap">${escapeHtml(cap.historySummary.join("\n"))}</div></details>` +
      `<div style="margin-top:12px;display:flex;gap:8px;justify-content:flex-end">` +
      `<button id="rc-cancel" style="padding:6px 14px">閉じる</button>` +
      `<button id="rc-send" style="padding:6px 14px;background:#2a78d6;color:#fff;border:none;border-radius:6px;font-weight:bold"` +
      `${!cap.scoutSentAt || !cap.firstReplyAt ? " disabled" : ""}>この内容で記録</button></div>` +
      "";
    document.body.appendChild(panel);

    panel.querySelector("#rc-cancel").addEventListener("click", () => panel.remove());
    panel.querySelector("#rc-send").addEventListener("click", () => {
      send(cap);
      panel.remove();
      toast(`<b>記録しました</b>（${escapeHtml(cap.name || "")}）<br>${escapeHtml(summaryOf(cap))}`);
    });
  }

  // まとめて取り込み（batch.js）からも使う
  // まとめて取り込みで読めなかった人を、シート（「📥 返信取り込み」）にも「読めなかった」として残す。
  // あとで手で開いて記録できるように、名前・年齢・会社名など一覧に出ている分だけを送る
  function sendFailure(media, info, reason) {
    chrome.runtime.sendMessage({ type: "rcCapture", capture: {
      media, name: info.name || "", age: info.age || "", company: info.company || "", profileText: info.profileText || "",
      scoutSentAt: "", firstReplyAt: "", firstReplyKind: "", candidateKinds: [], readFailed: reason,
    } });
  }

  window.__rc = { isHistoryPage, collectHistory, problemsOf, summaryOf, send, sendFailure, toast, escapeHtml, showPanel };

  // 拡張のアイコンから呼ばれたとき: 履歴の表がある画面なら記録、進捗の一覧ならまとめて取り込みを開く。
  // どちらかをしたら true を返す
  // doda X の画面で: 履歴の表がある画面なら記録、進捗の一覧ならまとめて取り込みを開く。どちらかをしたら true
  function openDoda() {
    if (window.__rcBatch && window.__rcBatch.isRunning()) {
      window.__rcBatch.resume();
      return true;
    }
    if (isHistoryPage()) {
      quickCapture();
      return true;
    }
    if (window.__rcBatch && window.__rcBatch.isListPage()) {
      window.__rcBatch.showPanel();
      return true;
    }
    return false;
  }

  // doda X・ビズリーチ以外のドメインで押されたとき: どの媒体の画面かを選んでもらう
  function showPlatformChooser() {
    const old = document.getElementById(PANEL_ID);
    if (old) old.remove();
    const panel = document.createElement("div");
    panel.id = PANEL_ID;
    Object.assign(panel.style, {
      position: "fixed", right: "24px", bottom: "84px", zIndex: 2147483647, width: "320px", background: "#fff", color: "#222",
      border: "1px solid #ccd", borderRadius: "10px", boxShadow: "0 4px 16px rgba(0,0,0,.25)", padding: "14px", fontSize: "13px",
    });
    panel.innerHTML =
      `<div style="font-weight:bold;font-size:15px;margin-bottom:8px">返信を記録: どの媒体の画面ですか？</div>` +
      `<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:10px">` +
      `<button id="rc-pick-close" style="padding:6px 12px">閉じる</button>` +
      `<button id="rc-pick-doda" style="padding:6px 12px">doda X</button>` +
      `<button id="rc-pick-biz" style="padding:6px 12px">ビズリーチ</button></div>`;
    document.body.appendChild(panel);
    panel.querySelector("#rc-pick-close").addEventListener("click", () => panel.remove());
    panel.querySelector("#rc-pick-doda").addEventListener("click", () => {
      panel.remove();
      if (!openDoda()) toast("doda X: 候補者の履歴（送信者・履歴区分・送信日時の表）か、進捗検索結果を開いてから押してください。", "#c0392b");
    });
    panel.querySelector("#rc-pick-biz").addEventListener("click", () => {
      panel.remove();
      if (window.__rcBiz) window.__rcBiz.capture();
    });
  }

  // 拡張のアイコンから呼ばれたとき。媒体はドメインで見分ける（doda X = doda-x.jp、ビズリーチ = es-support.jp、
  // RDS = hrtech.rikunabi.com）。
  // 何かしたら true を返す
  window.__rcOpen = function () {
    if (window.__rcRds && window.__rcRds.isRdsSite()) {
      // チャットが開いていればその人を記録、一覧ならまとめて取り込みを開く
      if (!window.__rcRds.isBatchRunning() && window.__rcRds.isRdsChat()) window.__rcRds.capture();
      else window.__rcRds.showBatchPanel();
      return true;
    }
    if (window.__rcBiz && window.__rcBiz.isBizreachSite()) {
      // 候補者のやり取りと職務経歴書が開いていればその人を記録、一覧ならまとめて取り込みを開く
      if (!window.__rcBiz.isBatchRunning() && window.__rcBiz.isBizreachPage()) window.__rcBiz.capture();
      else window.__rcBiz.showBatchPanel();
      return true;
    }
    if (/(^|\.)doda-x\.jp$/.test(location.hostname) || window !== window.top) return openDoda();
    showPlatformChooser();
    return true;
  };

  // 画面の切り替え（ページを読み直さない遷移）にも対応する
  ensureButton();
  new MutationObserver(() => {
    clearTimeout(window.__rcTimer);
    window.__rcTimer = setTimeout(ensureButton, 500);
  }).observe(document.documentElement, { childList: true, subtree: true });
})();
