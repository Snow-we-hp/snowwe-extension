// 返信の自動記録の裏側。画面（reply-capture/content.js・auto.js）から届いた返信の読み取りを、
// スカウト統計の受け付けの表（Supabase の stats_reply_capture_queue）に入れる。
// background.js のいちばん最後に try で囲んで読み込む（ここで失敗しても、スカウトの送信の記録には影響しない）。
//
// - 会社の Google アカウントでログインしている人の鍵で入れる（合言葉は要らない）。ログインしていなければ貯めておく
// - 送れなかったものは拡張の中に貯めておき、5分ごとに送り直す
// - 使う名前（メッセージ・保存・アラーム）は、どれも rc / snowWeReplyCapture で始め、今の処理と重ならないようにする
// - 拡張のアイコンの表示（バッジ）は、スカウトの記録が使っているので触らない

const RC_QUEUE_KEY = 'rcPendingCaptures';
const RC_SENT_KEY = 'rcSentCaptureKeys';
const RC_STATUS_KEY = 'rcCaptureStatus';
const RC_ALARM = 'snowWeReplyCaptureFlush';
const RC_TABLE = 'stats_reply_capture_queue';
let rcFlushing = false;

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.type !== 'rcCapture') return false;
  rcEnqueue(msg.capture)
    .then(r => sendResponse(r))
    .catch(e => sendResponse({ ok: false, error: (e && e.message) || String(e) }));
  return true;
});

chrome.alarms.create(RC_ALARM, { periodInMinutes: 5 });
chrome.alarms.onAlarm.addListener(a => { if (a.name === RC_ALARM) rcFlush(); });

async function rcEnqueue(cap) {
  if (!cap || typeof cap !== 'object') return { ok: false, error: '読み取り内容が空です' };
  const st = await chrome.storage.local.get([RC_QUEUE_KEY, RC_SENT_KEY]);
  const now = Date.now();
  const sent = rcPruneSent(st[RC_SENT_KEY], now);
  const r = rcAddToQueue(st[RC_QUEUE_KEY], sent, { ...cap, queuedVia: 'snowwe-extension' }, now);
  if (r.added) await chrome.storage.local.set({ [RC_QUEUE_KEY]: r.queue });
  if (r.added) rcFlush();
  return { ok: true, duplicate: r.duplicate };
}

async function rcSetStatus(status) {
  try { await chrome.storage.local.set({ [RC_STATUS_KEY]: { ...status, at: new Date().toISOString() } }); } catch (_) { /* 残せなくても送る処理は続ける */ }
}

async function rcFlush() {
  if (rcFlushing) return;
  rcFlushing = true;
  try {
    let queue = (await chrome.storage.local.get(RC_QUEUE_KEY))[RC_QUEUE_KEY] || [];
    if (!queue.length) return;
    const token = await getSupabaseAccessToken();
    if (!token) {
      await rcSetStatus({ pending: queue.length, error: '会社の Google アカウントでログインしていないため、返信の記録を貯めています' });
      return;
    }
    let lastError = '';
    while (queue.length) {
      const item = queue[0];
      let res;
      try {
        res = await fetch(`${SUPABASE_URL}/rest/v1/${RC_TABLE}`, {
          method: 'POST',
          headers: {
            apikey: SUPABASE_KEY,
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            Prefer: 'return=minimal',
          },
          body: JSON.stringify([rcQueueRow(rcStripForSend(item.capture))]),
        });
      } catch (e) {
        lastError = `つながりませんでした（${(e && e.message) || e}）`;
        break;
      }
      const stored = (await chrome.storage.local.get([RC_QUEUE_KEY, RC_SENT_KEY]));
      const rest = (stored[RC_QUEUE_KEY] || []).filter(x => x.queuedAt !== item.queuedAt || x.key !== item.key);
      if (res.ok) {
        const sent = rcPruneSent(stored[RC_SENT_KEY], Date.now());
        sent[item.key] = Date.now();
        await chrome.storage.local.set({ [RC_QUEUE_KEY]: rest, [RC_SENT_KEY]: sent });
        queue = rest;
        continue;
      }
      lastError = `受け付けられませんでした（${res.status}）`;
      if (rcFailureAction(res.status) === 'drop') {
        await chrome.storage.local.set({ [RC_QUEUE_KEY]: rest });
        queue = rest;
        continue;
      }
      break; // 権限がまだ無い・一時的な障害。貯めたまま、5分後に送り直す
    }
    await rcSetStatus({ pending: queue.length, error: lastError });
  } catch (e) {
    await rcSetStatus({ error: (e && e.message) || String(e) });
  } finally {
    rcFlushing = false;
  }
}
