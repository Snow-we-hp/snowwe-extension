// 候補者のやり取りを開いたら、ボタンを押さなくても返信を記録する（ビズリーチ・doda X・RDS）。
// 読み取りは、写してきた content.js・bizreach.js・rds.js・parse.js をそのまま使う。
//
// - 画面が落ち着いてから（2.5秒動きが無くなってから）、開いている人ごとに1回だけ読む
// - 読むためにやり取りをいちばん上まで送ったときは、読み終わったら元の位置に戻す
// - 送るのは、スカウトの日時・最初の返信・年齢がそろい、辞退だけではないときだけ（reply-capture/core.js の rcAutoDecision）。
//   それ以外は何もしない（右下の「返信を記録」ボタンを押せば、今までどおり確認画面が出る）
// - まとめて取り込みが動いている間は何もしない
// - ここで何が起きても、ほかの処理（スカウトの記録など）には影響しないよう、全部 try で囲む

(function () {
  if (window.__rcAutoLoaded) return;
  window.__rcAutoLoaded = true;

  const SETTLE_MS = 2500;
  const MAX_TRIES = 3; // 読み込みの途中で読んでしまったときのため、送れなかった人は間を空けて3回まで読み直す
  const RETRY_MS = 10000;
  const tried = new Map(); // この画面で読んだ人（見分け方は fingerprint）→ 読んだ回数
  const retries = new Map(); // 読み直しのために tried から外した人 → それまでに読んだ回数
  let busy = false;
  let timer = null;

  function candidateNameOnRds() {
    const el = document.querySelector('[class*="CandidateHeader-styles_candidate-name"]');
    return el ? (el.innerText || el.textContent || '').trim() : '';
  }

  // 今開いている人の見分け。読む対象の画面でなければ ''
  function fingerprint() {
    const rc = window.__rc, biz = window.__rcBiz, rds = window.__rcRds;
    if (!rc) return '';
    if (rds && rds.isRdsChat()) return `rds|${location.pathname}|${candidateNameOnRds()}`;
    if (biz && biz.isBizreachPage()) return `bizreach|${location.pathname}${location.search}`;
    if (rc.isHistoryPage() && typeof readCandidatePage === 'function') {
      const p = readCandidatePage(document, location.href);
      // 履歴のページを送ったら、もう一度読む（複数ページの人は全部のページがそろってから送る）
      return `doda|${location.href}|${p.name}|${p.age}|${(p.history || []).length}`;
    }
    return '';
  }

  // 読んでいる間に動いたスクロールを、元の位置に戻す
  async function keepScroll(fn) {
    const saved = [];
    try {
      document.querySelectorAll('*').forEach(el => {
        if (el.scrollHeight > el.clientHeight + 10) saved.push([el, el.scrollHeight - el.scrollTop]);
      });
    } catch (_) { /* 戻せないだけ */ }
    try {
      return await fn();
    } finally {
      // 古いやり取りを読み込むと上に足されて高さが増えるので、下からの距離を保って戻す
      saved.forEach(([el, fromBottom]) => {
        try { el.scrollTop = Math.max(0, el.scrollHeight - fromBottom); } catch (_) { /* 戻せないだけ */ }
      });
    }
  }

  async function readCurrent() {
    const rc = window.__rc, biz = window.__rcBiz, rds = window.__rcRds;
    if (rds && rds.isRdsChat()) {
      if (rds.isBatchRunning()) return null;
      return keepScroll(() => rds.read());
    }
    if (biz && biz.isBizreachPage()) {
      if (biz.isBatchRunning()) return null;
      return keepScroll(() => biz.read());
    }
    if (rc.isHistoryPage()) {
      if (window.__rcBatch && window.__rcBatch.isRunning()) return null;
      const { page, rows, missing } = rc.collectHistory();
      if (missing) return null; // 残りのページを開いたときに、もう一度ここに来る
      return typeof summarizeCandidate === 'function' ? summarizeCandidate(page, rows) : null;
    }
    return null;
  }

  function send(cap) {
    return new Promise(resolve => {
      try {
        chrome.runtime.sendMessage({ type: 'rcCapture', capture: cap }, r => {
          if (chrome.runtime.lastError) return resolve(null);
          resolve(r || null);
        });
      } catch (_) {
        resolve(null); // 拡張が読み込み直された直後など。次に開いたときにまた試す
      }
    });
  }

  async function attempt() {
    if (busy) return;
    let fp = '';
    try { fp = fingerprint(); } catch (_) { return; }
    if (!fp || tried.has(fp)) return;
    busy = true;
    const count = (tried.get(fp) || retries.get(fp) || 0) + 1;
    tried.set(fp, count);
    let again = false;
    try {
      const cap = await readCurrent();
      const decision = cap ? rcAutoDecision(cap) : { ok: false, reason: '' };
      if (!decision.ok) {
        // まだ読み込み中だった・職務経歴書がまだ開いていない、などは少し待ってもう一度。辞退だけの人は読み直さない
        again = decision.reason !== '返信が辞退だけ' && count < MAX_TRIES;
        return;
      }
      const r = await send({ ...rcStripForSend(cap), via: 'auto' });
      if (r && r.ok && !r.duplicate && window.__rc) {
        window.__rc.toast(`返信を自動で記録しました（${window.__rc.escapeHtml(cap.name || '')}）<br>${window.__rc.escapeHtml(window.__rc.summaryOf(cap))}`);
      }
    } catch (e) {
      console.warn('[Snow-we] 返信の自動記録で読めませんでした', e);
    } finally {
      busy = false;
      if (again) {
        setTimeout(() => {
          if (tried.get(fp) === count) { tried.delete(fp); retries.set(fp, count); schedule(); }
        }, RETRY_MS);
      }
    }
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(attempt, SETTLE_MS);
  }

  try {
    new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
    schedule();
  } catch (e) {
    console.warn('[Snow-we] 返信の自動記録を始められませんでした', e);
  }
})();
