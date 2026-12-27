// 返信の自動記録の「決めごと」だけを置く（画面にも Chrome にも触らない）。
// reply-capture/auto.js（画面）・reply-capture/bg.js（裏側）と tools/test_reply_capture.mjs から読み込む。
//
// 決まり:
// - 自動で送るのは、スカウトの日時・最初の返信の日時・年齢がそろい、返信が辞退だけではないときだけ。
//   読めないものは送らない（人がボタンを押せば、今までどおり確認画面が出る）。
// - 同じ人（媒体・氏名・年齢・スカウトの日時・最初の返信の日時が同じ）は、60日のあいだ2回送らない。
// - 受け付けの表に入れる形は、スカウト統計の Web アプリ（gas/返信の受け付け.gs の addCaptureToQueue_）と同じにする。
//   そのあとの突き合わせ・辞退の見分け・重複の外し方は、今の5分ごとの処理がそのまま行う。

const RC_SENT_DAYS = 60;
const RC_TEXT_MAX = 500;
const RC_PAYLOAD_MAX = 200000;
const RC_QUEUE_MAX = 300;

function rcNoSpace(s) {
  return String(s == null ? '' : s).replace(/[\s\u3000]/g, '');
}

// 同じ人の同じ返信かを見分ける鍵
function rcCaptureKey(cap) {
  const c = cap || {};
  return [c.media, rcNoSpace(c.name), c.age, c.scoutSentAt, c.firstReplyAt].map(v => String(v == null ? '' : v)).join('|');
}

// 自動で送ってよいか。{ ok, reason }
function rcAutoDecision(cap) {
  const c = cap || {};
  if (!c.media) return { ok: false, reason: '媒体が分からない' };
  if (c.media === 'bizreach' && c.paneFound === false) return { ok: false, reason: 'やり取りの欄が見つからない' };
  if (c.media === 'rds' && c.rowFound === false) return { ok: false, reason: '一覧に行が無く年齢が読めない' };
  if (!c.age) return { ok: false, reason: '年齢が読めない' };
  if (!c.scoutSentAt) return { ok: false, reason: 'スカウトの日時が読めない' };
  if (!c.firstReplyAt) return { ok: false, reason: '返信が無い' };
  const kinds = Array.isArray(c.candidateKinds) ? c.candidateKinds : [];
  if (kinds.length > 0 && kinds.every(k => k === '辞退')) return { ok: false, reason: '返信が辞退だけ' };
  return { ok: true, reason: '' };
}

// 送るときに外す項目（確認用の履歴など。今の返信取り込みの拡張と同じ）
function rcStripForSend(cap) {
  const { historySummary, templateHint, paneFound, rowFound, ...rest } = cap || {};
  return rest;
}

// 受け付けの表（stats_reply_capture_queue）に入れる1行
function rcQueueRow(cap) {
  const c = cap || {};
  const t = v => String(v === undefined || v === null ? '' : v).slice(0, RC_TEXT_MAX);
  return {
    status: '未処理',
    media: t(c.media),
    name: t(c.name),
    age: t(c.age),
    scout_sent_at: t(c.scoutSentAt),
    subject: t(c.scoutTitle),
    first_reply_kind: t(c.firstReplyKind),
    first_reply_at: t(c.firstReplyAt),
    candidate_id: t(c.candidateId),
    payload: JSON.stringify(c).slice(0, RC_PAYLOAD_MAX),
  };
}

// 送った記録（鍵 → 送った時刻）から、古いものを捨てる
function rcPruneSent(sent, now) {
  const out = {};
  const limit = now - RC_SENT_DAYS * 24 * 3600 * 1000;
  for (const [k, at] of Object.entries(sent || {})) {
    if (typeof at === 'number' && at >= limit) out[k] = at;
  }
  return out;
}

// 貯めておく分に足す。{ queue, added, duplicate }
// 自動のものは、送り済み・貯めてある分と同じなら足さない。ボタンで押したものは、人が決めたので必ず足す
// （同じ人が2回届いても、受け付けの側で「重複」「記録済み」になるだけ）
function rcAddToQueue(queue, sent, cap, now) {
  const q = Array.isArray(queue) ? queue.slice() : [];
  const key = rcCaptureKey(cap);
  const auto = cap && cap.via === 'auto';
  if (auto && ((sent && sent[key]) || q.some(x => x && x.key === key))) {
    return { queue: q, added: false, duplicate: true };
  }
  q.push({ key, capture: cap, queuedAt: now });
  // 送れない日が続いても大きくなりすぎないよう、古いものから捨てる
  while (q.length > RC_QUEUE_MAX) q.shift();
  return { queue: q, added: true, duplicate: false };
}

// 受け付けの表に入れられなかったときの返事から、次にどうするか。
// 'retry'（あとで送り直す）か 'drop'（送り直しても入らない形なので捨てる）
function rcFailureAction(status) {
  if (status === 400 || status === 413 || status === 422) return 'drop';
  return 'retry';
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    RC_SENT_DAYS, RC_QUEUE_MAX, rcCaptureKey, rcAutoDecision, rcStripForSend, rcQueueRow,
    rcPruneSent, rcAddToQueue, rcFailureAction,
  };
}
