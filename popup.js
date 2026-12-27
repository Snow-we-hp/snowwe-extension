// popup.js v1.14.1

const $ = id => document.getElementById(id);

// Supabase設定（content.jsと同一プロジェクト。承認待ちキューの読み書きに使用）
const SUPABASE_URL = 'https://ovwnyivqnqqiagutjxoo.supabase.co';
const SUPABASE_KEY = 'sb_publishable_tEQ4TOve0uCydsGiEm1cDA_D1LQ49wN';

// scouts / scout_queue の読み書きに使う鍵。会社の Google アカウントでログイン中ならその人の鍵、
// そうでなければ公開キー（ログインの管理は background.js。鍵が通らなければ公開キーで送り直す）
async function supabaseUserFetch(url, init = {}) {
  let token = null;
  try {
    const r = await chrome.runtime.sendMessage({ type: 'getSupabaseAccessToken' });
    token = (r && r.token) || null;
  } catch (_) {}
  const withKey = key => ({ ...init, headers: { ...(init.headers || {}), apikey: SUPABASE_KEY, Authorization: `Bearer ${key}` } });
  const res = await fetch(url, withKey(token || SUPABASE_KEY));
  if (token && res.status === 401) return fetch(url, withKey(SUPABASE_KEY));
  return res;
}

const _ANTHROPIC_HEADERS = {
  'Content-Type': 'application/json',
  'anthropic-version': '2023-06-01',
  'anthropic-dangerous-direct-browser-access': 'true'
};

// ポジション提案1回分のトークン数と金額を集計する。合計額の表示だけでは
// どの処理が費用の大半を占めているのか分からず、削る場所を推測で決めることに
// なるため。コンソールを開かなくても分かるよう、結果カードの下に出す
let _usageTally = null;

// APIを呼ぶ前に、利用額が上限に達していないか確認する。
// 利用額を表示するだけでは、気づいたときには使い切っている
async function assertWithinApiBudget() {
  let res;
  try {
    res = await chrome.runtime.sendMessage({ type: 'checkApiBudget' });
  } catch (_) {
    return; // 確認できない場合は止めない（費用と無関係な理由で業務を止めないため）
  }
  if (res && res.ok === false) throw new Error(res.reason || 'API利用額が上限に達しました');
}

async function claudeFetch(apiKey, body, maxRetries = 4) {
  await assertWithinApiBudget();
  let delay = 3000;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { ..._ANTHROPIC_HEADERS, 'x-api-key': apiKey },
      body: JSON.stringify(body)
    });
    if (response.status === 529 || response.status === 429) {
      if (attempt === maxRetries) throw new Error('APIが混み合っています。しばらく待ってから再試行してください。');
      await new Promise(r => setTimeout(r, delay));
      delay = Math.min(delay * 2, 30000);
      continue;
    }
    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      throw new Error(err.error?.message || `APIエラー (${response.status})`);
    }
    const data = await response.json();
    // 呼び出しごとの内訳をコンソールに出す。合計額（API利用額の表示）だけでは
    // どの処理が費用の大半を占めているのか分からず、削る場所を推測で決めることに
    // なるため。単価はHaiku 4.5が入力$1/出力$5、Sonnet 4.6が入力$3/出力$15（100万トークンあたり）
    if (data.usage) {
      const price = body.model?.includes('sonnet') ? { i: 3, o: 15 } : { i: 1, o: 5 };
      const cost = (data.usage.input_tokens || 0) / 1e6 * price.i
                 + (data.usage.output_tokens || 0) / 1e6 * price.o;
      console.log(`[Snow-we] API呼び出し: 入力${data.usage.input_tokens}トークン / `
        + `出力${data.usage.output_tokens}トークン / $${cost.toFixed(4)} (${body.model})`);
      if (_usageTally) {
        _usageTally.calls.push({
          input: data.usage.input_tokens || 0,
          output: data.usage.output_tokens || 0,
          cost,
        });
        _usageTally.cost += cost;
      }
    }
    await recordApiCost(body.model, data.usage);
    return data;
  }
}

// API利用額の記録はbackground.js（service worker）に一元化する。
// ポップアップは閉じると同時にJSが即座に終了するため、ここでchrome.storage.local
// に直接書き込むと、ユーザーが結果を見てすぐポップアップを閉じた場合に書き込みが
// 完了せず記録が失われる（実際の請求額と大きく乖離する原因になっていた）。
async function recordApiCost(model, usage) {
  if (!usage) return;
  try {
    const res = await chrome.runtime.sendMessage({ type: 'recordApiCost', model, usage });
    if (res?.stats) renderApiCostDisplay(res.stats);
  } catch (_) {}
}

function renderApiCostDisplay(stats) {
  const el = $('api-cost-display');
  if (!el || !stats) return;
  const today = new Date().toISOString().slice(0, 10);
  const todayUSD = stats.byDate[today] || 0;
  el.textContent = `API利用額 — 本日: $${todayUSD.toFixed(3)} / 累計: $${(stats.totalUSD || 0).toFixed(2)}`;
}

// 結果の箱・メッセージに状態（ok / ng / warn / なし）を付けて文を出す。色は popup.html の状態色だけを使う
function setResult(el, state, text) {
  if (!el) return;
  el.classList.remove('ok', 'ng', 'warn', 'msg-ok', 'msg-ng', 'msg-warn', 'msg-muted');
  const panel = el.classList.contains('result-panel');
  if (state) el.classList.add(panel ? state : `msg-${state}`);
  if (text !== undefined) el.textContent = text;
}

// API利用額の上限。上限に達したらAPIを呼ばないので、いまの消化状況を常に出しておく
async function refreshBudgetUI() {
  const res = await chrome.runtime.sendMessage({ type: 'getApiBudget' });
  if (!res || res.error) return;
  const daily = $('budget-daily');
  const monthly = $('budget-monthly');
  if (daily && document.activeElement !== daily) daily.value = res.budget.dailyUSD;
  if (monthly && document.activeElement !== monthly) monthly.value = res.budget.monthlyUSD;
  renderHeaderUsage(res);
  const el = $('budget-status');
  if (!el) return;
  const over = (used, limit) => limit > 0 && used >= limit;
  const stopped = over(res.todayUSD, res.budget.dailyUSD) || over(res.monthUSD, res.budget.monthlyUSD);
  setResult(el, stopped ? 'ng' : null);
  el.textContent = stopped
    ? `上限に達しています（本日 $${res.todayUSD.toFixed(2)} / 今月 $${res.monthUSD.toFixed(2)}）。上限を上げるまでAI機能は動きません`
    : `本日 $${res.todayUSD.toFixed(2)} / 今月 $${res.monthUSD.toFixed(2)}（0で無制限）`;
}

// 右上に、今日と今月の AI 利用額を出す。上限の8割を超えたら黄、上限に達したら赤
function renderHeaderUsage(res) {
  const chip = $('header-usage');
  if (!chip || !res) return;
  const today = Number(res.todayUSD) || 0, month = Number(res.monthUSD) || 0;
  const b = res.budget || {};
  const ratio = (used, limit) => (Number(limit) > 0 ? used / Number(limit) : 0);
  const worst = Math.max(ratio(today, b.dailyUSD), ratio(month, b.monthlyUSD));
  $('usage-today').textContent = `$${today.toFixed(2)}`;
  $('usage-month').textContent = `$${month.toFixed(2)}`;
  chip.classList.toggle('over', worst >= 1);
  chip.classList.toggle('near', worst >= 0.8 && worst < 1);
  const limits = [b.dailyUSD > 0 ? `1日の上限 $${b.dailyUSD}` : '', b.monthlyUSD > 0 ? `1か月の上限 $${b.monthlyUSD}` : ''].filter(Boolean).join('・');
  const co = res.company;
  chip.classList.toggle('has-co', !!co);
  if (co) {
    $('usage-co-today').textContent = `$${co.todayUSD.toFixed(2)}`;
    $('usage-co-month').textContent = `$${co.monthUSD.toFixed(2)}`;
  }
  chip.title = `AIの利用額　自分（このPC）今日 $${today.toFixed(2)}／今月 $${month.toFixed(2)}\n${limits || '上限なし'}`
    + (co ? `\n全社（拡張機能を使っている${co.members}人分）今日 $${co.todayUSD.toFixed(2)}／今月 $${co.monthUSD.toFixed(2)}` : '');
  chip.hidden = false;
}

// APIキーを表示／コピーする（共有設定などに貼るため）。表示は押したときだけ
document.addEventListener('DOMContentLoaded', () => {
  const input = $('api-key'), toggle = $('api-key-toggle'), copy = $('api-key-copy'), status = $('api-key-copy-status');
  if (!input || !toggle || !copy) return;
  toggle.addEventListener('click', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    toggle.textContent = show ? 'キーを隠す' : 'キーを表示';
    toggle.setAttribute('aria-pressed', String(show));
  });
  copy.addEventListener('click', async () => {
    const key = sanitizeApiKey(input.value);
    if (!key) { status.textContent = 'キーが入っていません'; return; }
    try {
      await navigator.clipboard.writeText(key);
      status.textContent = 'コピーしました';
    } catch (_) {
      status.textContent = 'コピーできませんでした。「キーを表示」から選んでコピーしてください';
    }
    setTimeout(() => { status.textContent = ''; }, 3000);
  });
});

document.addEventListener('DOMContentLoaded', () => {
  // 右上の利用額を押したら、設定タブの上限の欄へ
  $('header-usage')?.addEventListener('click', () => {
    document.querySelector('.tab-btn[data-tab="settings"]')?.click();
    $('budget-daily')?.scrollIntoView({ block: 'center' });
  });
  // AI を使うたびに利用額が増えるので、そのたびに出し直す
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.apiCostStats || changes.apiBudget)) refreshBudgetUI().catch(() => {});
  });
});

document.addEventListener('DOMContentLoaded', () => {
  const btn = $('budget-save-btn');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    await chrome.runtime.sendMessage({
      type: 'setApiBudget',
      dailyUSD: $('budget-daily').value,
      monthlyUSD: $('budget-monthly').value,
    });
    await refreshBudgetUI();
    const el = $('budget-status');
    if (el) el.textContent = `保存しました — ${el.textContent}`;
  });
});

// ホスト名から媒体名を判定（フィードバック記録用。content.jsのgetPlatform()と同じ対応）
function platformFromHostname(hostname = '') {
  if (/bizreach|es-support/.test(hostname)) return 'bizreach';
  if (/doda-x|x\.doda/.test(hostname)) return 'dodax';
  if (/ambi|en-ambi/.test(hostname)) return 'ambi';
  if (/green-japan/.test(hostname)) return 'green';
  if (/mynavi/.test(hostname)) return 'mynavi';
  if (/rikunabi|hrtech|recruitdirect/.test(hostname)) return 'rds';
  return hostname || 'unknown';
}

// 単体判定の訂正フィードバックを記録する。ポップアップは独立したコンテキストで
// 完結するため、doda-xのようにページ遷移でオンページのバッジ・訂正ボタンが
// 消えてしまう媒体でも、ここから確実にフィードバックを記録できる
async function saveFeedback(profileSummary, aiVerdict, correction, platform) {
  const ts = Date.now();
  try {
    const stored = await chrome.storage.local.get(['snowWeFeedbacks']);
    const feedbacks = stored.snowWeFeedbacks || [];
    feedbacks.unshift({ profileSummary, aiVerdict, correction, platform, ts });
    if (feedbacks.length > 50) feedbacks.length = 50;
    await chrome.storage.local.set({ snowWeFeedbacks: feedbacks });
  } catch (_) {}

  try {
    const { gasSettings } = await chrome.storage.local.get(['gasSettings']);
    const gasUrl = gasSettings?.url || gasSettings?.dbUrl;
    const secret = gasSettings?.secret || 'snowwe2024';
    // 以前はここに ON/OFF の切り替えがあったが、使われていなかったので外した（常に保存する）
    if (gasUrl) {
      await chrome.runtime.sendMessage({
        type: 'gasPost',
        url: gasUrl,
        payload: {
          action: 'saveFeedback',
          secret,
          recruiter: gasSettings?.recruiter || '',
          platform,
          aiVerdict,
          correction,
          profileSummary,
          ts,
        }
      });
    }
  } catch (_) {}
}

// 判定結果に「訂正」ボタンを表示する（ポップアップ内で完結・ページ遷移の影響を受けない）
function renderFeedbackButtons(overall, profileSummary, platform) {
  const el = $('screening-feedback');
  if (!el) return;
  const options = overall === 'OK'
    ? [{ label: '実は NG', value: 'NG' }]
    : overall === 'NG'
    ? [{ label: '実は OK', value: 'OK' }]
    : [{ label: 'OK', value: 'OK' }, { label: 'NG', value: 'NG' }];

  el.style.display = '';
  el.className = 'feedback-row';
  el.innerHTML = '<span class="feedback-label">判定を訂正</span>';
  options.forEach(({ label, value }) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn feedback-btn';
    btn.textContent = label;
    btn.addEventListener('click', async () => {
      el.innerHTML = '<span class="feedback-label">保存中…</span>';
      await saveFeedback(profileSummary, overall, value, platform);
      el.innerHTML = `<span class="feedback-done">訂正を記録しました（${escapeHtml(value)}）</span>`;
    });
    el.appendChild(btn);
  });
}

// ============================================================
// 初期化
// ============================================================
document.addEventListener('DOMContentLoaded', async () => {
  try {
  // バージョン表示を manifest から自動更新
  try {
    const mv = chrome.runtime.getManifest();
    const vEl = document.querySelector('.header-text .sub');
    if (vEl && mv.version) vEl.textContent = `v${mv.version}`;
  } catch (_) {}

  const result = await chrome.storage.local.get(['apiKey', 'currentPosition']).catch(() => ({}));
  if (result.apiKey) $('api-key').value = result.apiKey;

  try {
    const costResult = await chrome.storage.local.get(['apiCostStats']);
    renderApiCostDisplay(costResult.apiCostStats || { totalUSD: 0, byDate: {} });
  } catch (_) {}

  refreshBudgetUI().catch(() => {});

  // background.js からポジション一覧を取得してセレクタを初期化
  // MV3サービスワーカーが停止中の場合 sendMessage が失敗することがあるため try-catch
  const posSel = $('position-select');
  let positions = [];
  try {
    const resp = await chrome.runtime.sendMessage({ type: 'getPositionList' });
    positions = resp?.positions || [];
  } catch (_) {}
  (positions || []).forEach(name => {
    posSel.appendChild(new Option(name, name));
  });
  // 保存済みのポジションを復元
  if (result.currentPosition) posSel.value = result.currentPosition;
  // この選択欄は display:none で画面に出しておらず（使われていないため隠した）、
  // 誰も操作していない。にもかかわらずポップアップを開くたびに
  // 「選択されていることになっている先頭の項目」を保存していたため、
  // 身に覚えのないポジション名が保存され続けていた。
  // 実データで、doda XとLinkedInの記録のポジションが、送信画面のテンプレートでは
  // なくこの値（ポジション一覧の先頭）になっていた。保存はしない
  // ポジション変更時にchrome.storageへ保存
  posSel.addEventListener('change', () => {
    chrome.storage.local.set({ currentPosition: posSel.value });
  });

  // タブ切り替え
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
      btn.classList.add('active');
      $(`tab-${btn.dataset.tab}`).classList.add('active');
    });
  });

  // 承認待ちは「選定」タブの中に折りたたんで置いている。開いたときに読み込む
  const approvalSection = $('approval-section');
  if (approvalSection) {
    approvalSection.addEventListener('toggle', () => {
      if (approvalSection.open) renderApprovalQueue();
    });
  }

  // 担当者名の選択肢は、アカウントから名前を決める一覧（staff-from-account.js）から作る。
  // 新しいメンバーを足すときに、直す場所を1か所にするため
  fillRecruiterOptions();

  // 社格チェックボックス
  document.querySelectorAll('#company-tier-group .checkbox-item').forEach(label => {
    label.addEventListener('click', () => {
      const cb = label.querySelector('input');
      cb.checked = !cb.checked;
      label.classList.toggle('checked', cb.checked);
    });
  });

  await loadSettings();

  // 記録不備アラート（Slack等の通知は使わず、popupを開いた時にだけ静かに知らせる）
  renderAnomalyBanner();
  chrome.runtime.sendMessage({ type: 'refreshAnomalies' }).then(() => renderAnomalyBanner()).catch(() => {});
  } catch (e) {
    console.error('[Snow-we] popup初期化エラー:', e);
  }
});

// ============================================================
// 記録不備アラート（担当者・会社名・ポジション名が空欄で記録されたケース）
// Slackのような即時プッシュ通知はうるさくなりがちなので採用せず、
// popupを開いた自然なタイミングでだけ、GAS側の検出結果を表示する。
// ============================================================
async function renderAnomalyBanner() {
  const { recordAnomalies } = await chrome.storage.local.get(['recordAnomalies']).catch(() => ({}));
  const items = recordAnomalies?.items || [];
  const banner = $('anomaly-banner');
  const text = $('anomaly-banner-text');
  if (!banner || !text) return;
  if (items.length === 0) { banner.style.display = 'none'; return; }
  const preview = items.slice(0, 3)
    .map(a => `・${a.recruiter || '不明'} / ${a.company || '不明'} / ${a.missing}`).join('\n');
  text.textContent = `スカウト記録に不備が${items.length}件あります\n${preview}` +
    (items.length > 3 ? `\n...他${items.length - 3}件` : '');
  banner.style.display = 'block';
}

$('anomaly-ack-btn')?.addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'ackAnomalies' }).catch(() => {});
  renderAnomalyBanner();
});

// ============================================================
// APIキー保存
// ============================================================
// APIキーからASCII範囲外の文字を除去する
function sanitizeApiKey(raw) {
  return (raw || '').replace(/[^\x21-\x7E]/g, '').trim();
}

$('save-btn').addEventListener('click', () => {
  const raw = $('api-key').value;
  const key = sanitizeApiKey(raw);
  if (!key) return;

  // 除去された文字があれば入力欄を更新して通知
  if (key !== raw.trim()) {
    $('api-key').value = key;
    $('save-btn').textContent = '不正な文字を除いて保存';
    setTimeout(() => { $('save-btn').textContent = '保存'; }, 3000);
  } else {
    $('save-btn').textContent = '保存済';
    setTimeout(() => { $('save-btn').textContent = '保存'; }, 2000);
  }

  chrome.storage.local.set({ apiKey: key });
});

// ============================================================
// 設定の保存・読み込み
// ============================================================
async function loadSettings() {
  const r = await chrome.storage.local.get(['screeningCriteria', 'gasSettings', 'autoRunConfig', 'positionsApiToken']);
  if (r.positionsApiToken) $('positions-api-token').value = r.positionsApiToken;
  const c = r.screeningCriteria || {};
  const gas = r.gasSettings || {};

  if (c.ageMin) $('age-min').value = c.ageMin;
  if (c.ageMax) $('age-max').value = c.ageMax;
  const ai = c.ageIncome || {};
  if (ai.age20s)    $('income-20s').value    = ai.age20s;
  if (ai.age30to35) $('income-30to35').value = ai.age30to35;
  if (ai.age36to39) $('income-36to39').value = ai.age36to39;
  if (ai.age40to42) $('income-40to42').value = ai.age40to42;
  if (ai.age43to45) $('income-43to45').value = ai.age43to45;
  if (c.educationReq) $('education-req').value = c.educationReq;
  if (c.minTenure) $('min-tenure').value = c.minTenure;
  if (c.requiredKeywords) $('required-keywords').value = c.requiredKeywords;
  if (c.excludeCompanies !== undefined) {
    $('exclude-companies').value = c.excludeCompanies;
  } else {
    $('exclude-companies').value = 'アクセンチュア, ベイカレント';
  }
  if (c.excludeKeywords) $('exclude-keywords').value = c.excludeKeywords;
  if (c.autoTagName) $('auto-tag-name').value = c.autoTagName;

  if (gas.recruiter) $('gas-recruiter').value = gas.recruiter;
  // ログイン中は、アカウントから決めた名前で上書きして手で変えられなくする（保存していた名前が違っていても）
  refreshLoginBar();
  if (gas.url) $('gas-url').value = gas.url;
  if (gas.dbUrl) $('gas-db-url').value = gas.dbUrl;
  if (gas.secret) $('gas-secret').value = gas.secret;
  if (gas.positionUrl) $('position-gas-url').value = gas.positionUrl;

  const arc = r.autoRunConfig || {};
  $('auto-run-enabled').checked = arc.enabled || false;
  $('auto-run-hour').value = arc.hour ?? 2;
  $('auto-run-minute').value = arc.minute ?? 0;
  $('auto-run-max-pages').value = arc.maxPagesPerUrl ?? 2;
  $('auto-run-concurrency').value = arc.concurrency ?? 1;
  $('auto-run-urls').value = (arc.urls || []).join('\n');

  if (c.companyTiers && c.companyTiers.length > 0) {
    document.querySelectorAll('#company-tier-group .checkbox-item').forEach(label => {
      const val = label.dataset.value;
      const cb = label.querySelector('input');
      if (c.companyTiers.includes(val)) {
        cb.checked = true;
        label.classList.add('checked');
      }
    });
  }
}

$('settings-save-btn').addEventListener('click', async () => {
  const companyTiers = [];
  document.querySelectorAll('#company-tier-group input:checked').forEach(cb => {
    companyTiers.push(cb.value);
  });

  const parseIncome = id => { const v = $(id).value; return v ? parseInt(v) : null; };
  const criteria = {
    ageMin: $('age-min').value ? parseInt($('age-min').value) : null,
    ageMax: $('age-max').value ? parseInt($('age-max').value) : null,
    ageIncome: {
      age20s:    parseIncome('income-20s'),
      age30to35: parseIncome('income-30to35'),
      age36to39: parseIncome('income-36to39'),
      age40to42: parseIncome('income-40to42'),
      age43to45: parseIncome('income-43to45'),
    },
    companyTiers,
    educationReq: $('education-req').value,
    minTenure: $('min-tenure').value ? parseFloat($('min-tenure').value) : null,
    requiredKeywords: $('required-keywords').value.trim(),
    excludeCompanies: $('exclude-companies').value.trim(),
    excludeKeywords: $('exclude-keywords').value.trim(),
    autoTagName: $('auto-tag-name').value.trim(),
  };

  const gasSettings = {
    recruiter: $('gas-recruiter').value.trim(),
    url: $('gas-url').value.trim(),
    dbUrl: $('gas-db-url').value.trim(),
    secret: $('gas-secret').value.trim(),
    positionUrl: $('position-gas-url').value.trim(),
  };
  // recruiterNameを単独でも保存（content scriptからの読み込みを安定化）
  chrome.storage.local.set({ recruiterName: gasSettings.recruiter });

  const autoRunConfig = {
    enabled: $('auto-run-enabled').checked,
    hour: parseInt($('auto-run-hour').value) || 2,
    minute: parseInt($('auto-run-minute').value) || 0,
    maxPagesPerUrl: parseInt($('auto-run-max-pages').value) || 2,
    concurrency: Math.min(parseInt($('auto-run-concurrency').value) || 1, 3),
    urls: $('auto-run-urls').value.split('\n').map(u => u.trim()).filter(Boolean),
  };

  const positionsApiToken = $('positions-api-token').value.trim();
  await chrome.storage.local.set({ screeningCriteria: criteria, gasSettings, autoRunConfig, positionsApiToken });
  // トークンを差し替えたらキャッシュは無効。次回取得で取り直させる
  await chrome.storage.local.remove(['positionsCache']);
  chrome.runtime.sendMessage({ type: 'setAutoRunAlarm', autoRunConfig }).catch(() => {});

  const saved = $('settings-saved');
  saved.style.display = 'block';
  setTimeout(() => { saved.style.display = 'none'; }, 2000);
});

// 夜間自動実行 テスト実行
$('auto-run-test-btn').addEventListener('click', async () => {
  const urls = $('auto-run-urls').value.split('\n').map(u => u.trim()).filter(Boolean);
  const maxPages = parseInt($('auto-run-max-pages').value) || 2;
  const statusEl = $('auto-run-test-status');

  if (urls.length === 0) {
    statusEl.style.display = 'block';
    statusEl.textContent = 'URLを1件以上入力してください';
    return;
  }

  // 設定を一時保存してstartAutoRunをトリガー
  const autoRunConfig = {
    enabled: true,
    hour: parseInt($('auto-run-hour').value) || 2,
    minute: parseInt($('auto-run-minute').value) || 0,
    maxPagesPerUrl: maxPages,
    urls,
  };
  await chrome.storage.local.set({ autoRunConfig });
  chrome.runtime.sendMessage({ type: 'startAutoRunNow', autoRunConfig }).catch(() => {});

  statusEl.style.display = 'block';
  statusEl.textContent = `▶ テスト実行開始: ${urls.length}件のURLを順番に処理します。ブラウザのタブが自動で開きます。`;
});

// GAS接続テスト
$('gas-test-btn').addEventListener('click', async () => {
  const url = $('gas-url').value.trim();
  const recruiter = $('gas-recruiter').value;
  const secret = $('gas-secret').value.trim();
  const resultEl = $('gas-test-result');
  resultEl.style.display = 'block';
  setResult(resultEl, null);

  if (!url) { setResult(resultEl, 'ng', 'GAS の URL を入力してください'); return; }
  if (!recruiter) { setResult(resultEl, 'ng', '担当者を選んでください'); return; }

  resultEl.textContent = '接続中...';
  try {
    const res = await fetch(url, {
      method: 'POST',
      body: JSON.stringify({
        secret,
        recruiter,
        company: '【テスト】接続確認',
        age: '30',
        media: 'rds',
        position: 'テスト',
        industry: 'テスト',
        ts: Date.now(),
      }),
    });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = { raw: text }; }
    if (data.ok) {
      setResult(resultEl, 'ok', data.sheet
        ? `つながりました。シート「${data.sheet}」の${data.row}行目に書き込みました`
        : 'つながりました。スプレッドシートへの書き込みを確認しました');
    } else {
      setResult(resultEl, 'ng', `つながりませんでした：${data.error || text}`);
    }
  } catch (e) {
    setResult(resultEl, 'ng', `通信できませんでした：${e.message}`);
  }
});

// ============================================================
// タブ1: パーソナライズ文生成
// ============================================================
$('generate-btn').addEventListener('click', () => runGenerate());
$('regen-btn').addEventListener('click', () => runGenerate());

$('copy-btn').addEventListener('click', () => {
  const text = $('result-text').textContent;
  navigator.clipboard.writeText(text).then(() => {
    $('copy-btn').textContent = 'コピーしました!';
    $('copy-btn').classList.add('copied');
    setTimeout(() => {
      $('copy-btn').textContent = '文のみコピー';
      $('copy-btn').classList.remove('copied');
    }, 2000);
  });
});

$('copy-template-btn').addEventListener('click', async () => {
  const btn = $('copy-template-btn');
  const personalized = $('result-text').textContent.trim();
  const positionName = await getPositionForGenerate();

  btn.disabled = true;
  btn.textContent = '文面を作成中...';

  let template;
  let usedFull = true;
  try {
    const full = await buildFullTemplate(personalized, positionName);
    template = full.text;
    showTrackRecordWarning(full.trackRecordReview);
  } catch (e) {
    // ポジションマスタに無い・APIに届かない場合は、拡張機能内蔵の簡易テンプレートで出す。
    // 文面が短くなるだけで、コピーできない状態にはしない
    console.warn('[Snow-we] 完成版テンプレートを取得できませんでした:', e.message);
    template = buildTemplate(personalized, positionName);
    usedFull = false;
  }

  try {
    await navigator.clipboard.writeText(template);
    btn.textContent = usedFull ? 'コピーしました!' : 'コピーしました（簡易版）';
    btn.classList.add('copied');
  } catch (e) {
    btn.textContent = 'コピーに失敗しました';
  }
  setTimeout(() => {
    btn.textContent = 'テンプレ全文をコピー';
    btn.classList.remove('copied');
    btn.disabled = false;
  }, 2000);
});

// 候補者管理システム側の完成版スカウト文面を取得し、生成したパーソナライズ文を差し込む。
// ファームごとの年収レンジ・強み・残業訴求の出し分けはサーバー側のテンプレートが持って
// いるので、拡張機能では組み立てず取得するだけにする
async function buildFullTemplate(personalizedLine, positionName) {
  const res = await chrome.runtime.sendMessage({ type: 'getScoutTemplate', label: positionName });
  if (!res?.ok || !res.body) throw new Error(res?.error || 'テンプレートを取得できませんでした');
  return { text: insertPersonalizedLine(res.body, personalizedLine), trackRecordReview: res.trackRecordReview || null };
}

// 候補者管理システムで、見直していない新しい内定があるときだけ出す。
// 文面の実績（オファー獲得の人数など）は「設定 → 実績の数字」で人が直すので、
// 新しい内定のあとに直し忘れたまま送らないよう、コピーしたときに気づけるようにする
function showTrackRecordWarning(review) {
  const el = $('track-record-warn');
  if (!el) return;
  if (review && review.message) {
    el.textContent = review.message;
    el.hidden = false;
  } else {
    el.hidden = true;
    el.textContent = '';
  }
}

// パーソナライズ文は「当方の経験上、面接次第では〜」の直前に入れる。
// 拡張機能内蔵テンプレートと同じ位置で、導入のすぐ後に候補者ごとの内容が来る。
// 差し込み位置が見つからない場合は、末尾に付けて分かりにくくなるより、
// 呼び出し元で内蔵テンプレートに切り替えさせる
function insertPersonalizedLine(body, line) {
  const text = (line || '').trim();
  if (!text) return body;
  const idx = body.indexOf('当方の経験上、');
  if (idx === -1) throw new Error('パーソナライズ文の差し込み位置が見つかりませんでした');
  return `${body.slice(0, idx)}${text}\n\n${body.slice(idx)}`;
}

// ポジション名の接頭辞から、募集元のファーム名を判別する。
// 従来はテンプレート・生成プロンプトの両方で「アクセンチュア」が固定文字列に
// なっていたため、EY・PwC・KPMG・デロイトの案件でも候補者に「アクセンチュアの
// 〇〇のポジション」という文面が送られてしまっていた。
// 判別できない場合は空文字を返し、ファーム名に触れない書き方にする
// （誤った社名を書くくらいなら、書かない方が安全なため）
// ポジション名を「クライアント企業名」と「ポジション名」に分ける。
// 現行の表示名は「ファーム名｜ポジション名」（候補者管理システムのfirm列を
// 日本語化したもの）。過去に保存されたcurrentPositionには「AC）」のような
// 接頭辞形式やファーム名なしのものも残っているため、そちらも解釈する
function splitPositionLabel(positionName) {
  const p = (positionName || '').trim();
  const sep = p.indexOf('｜');
  if (sep > 0) {
    return { company: p.slice(0, sep).trim(), position: p.slice(sep + 1).trim() };
  }
  return { company: detectClientCompany(p), position: p };
}

function detectClientCompany(positionName) {
  const p = (positionName || '').trim();
  const sep = p.indexOf('｜');
  if (sep > 0) return p.slice(0, sep).trim();
  if (/^AC\s*[）)]/.test(p)) return 'アクセンチュア';
  if (/^BC\s*[（()）]/.test(p)) return 'ベイカレント';
  if (/^DTC\s*[（()）]/.test(p)) return 'デロイト トーマツ コンサルティング';
  if (/^EY\s*[（()）]/i.test(p)) return 'EY';
  if (/^PwC/i.test(p)) return 'PwC';
  if (/^KPMG/i.test(p)) return 'KPMG';
  return '';
}

function buildTemplate(personalizedLine, positionName) {
  const split = splitPositionLabel(positionName);
  const pos = split.position || '営業戦略コンサルタント';
  const company = split.company;
  const intro = company
    ? `この度、貴方様のご経歴を拝見し、${company}の「${pos}」のポジションに高い親和性を感じ、ご連絡いたしました。`
    : `この度、貴方様のご経歴を拝見し、「${pos}」のポジションに高い親和性を感じ、ご連絡いたしました。`;
  return `候補者様

初めまして。ハイクラス転職エージェント、株式会社Snow-we.Inc代表の桝井と申します。

${intro}

${personalizedLine}

当方の経験上、面接次第ではありますが、かなり高い確度で本ポジションにてオファーが出ると感じます。

また、コンサルの長時間労働等をご懸念される方も多いですが、働き方改革も相当に進んでおり、残業平均は月20時間程度でWLBを大事にしながら、無理なく新たなチャレンジをしていける環境に変貌しております。

ポジション詳細のご紹介の前に少しだけ、弊社と当方のご紹介をさせてください。`;
}

// content.jsが動いているか確認し、必要なら再注入してからプロフィール取得
// fullProfile を指定すると、職務経歴を長め（8,000字）に取る。既定の2,500字だと
// 前職・前々職が切り落とされ、ポジション提案の検索に効かないため
async function getProfileSafe(tab, { fullProfile = false } = {}) {
  // pingでcontent.js動作確認
  const isAlive = await chrome.tabs.sendMessage(tab.id, { action: 'ping' })
    .then(() => true).catch(() => false);

  if (!isAlive) {
    // 動いていない → 再注入
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['linkedin-profile.js', 'content.js'] });
      await new Promise(r => setTimeout(r, 1000));
    } catch (e) {
      throw new Error('このページでは動作できません。対応している媒体の候補者ページを開いてください。');
    }
  }

  // プロフィール取得
  try {
    return await chrome.tabs.sendMessage(tab.id, { action: 'getProfile', fullProfile });
  } catch (e) {
    throw new Error('プロフィールの取得に失敗しました。ページを再読み込みしてください。');
  }
}

// プロフィールらしいテキストか判定する（文字数だけでなく、職歴系キーワードの
// 有無も見る。ページ共通メニュー等の無関係なテキストを誤って抽出した場合、
// 文字数は稼げてしまうがキーワードは一切含まれないため、これで弾ける）
const PROFILE_LIKELY_KEYWORDS = [
  '職務経歴', '職歴', 'スキル', '経験職種', '経験業種', '業務内容', '仕事内容',
  '学歴', '最終学歴', '資格', '自己PR', '語学', '転職理由', '希望条件', '希望職種', '希望年収',
  // LinkedIn（linkedin-profile.js が見出しを【職歴】【教育】【スキル】の形で残す。英語UIも）
  '教育', 'Experience', 'Education', 'Skills',
];
function isLikelyProfileText(text) {
  const trimmed = (text || '').trim();
  if (trimmed.length < 200) {
    return { ok: false, reason: `${trimmed.length}文字` };
  }
  const hasKeyword = PROFILE_LIKELY_KEYWORDS.some(kw => trimmed.includes(kw));
  // 「職務経歴」等の見出し語を使わず、経歴要約の文章だけで構成された実在の
  // プロフィール（実データで確認）を誤って弾いてしまっていた。この長さの
  // 自然な文章が無関係なメニュー等のゴミテキストである可能性は低いため、
  // 十分に長ければ（800文字以上）キーワードが無くても許可する
  if (!hasKeyword && trimmed.length < 800) {
    return { ok: false, reason: '職歴らしい内容が見当たりません' };
  }
  return { ok: true };
}

async function runGenerate() {
  const apiKey = sanitizeApiKey($('api-key').value);
  if (!apiKey) {
    setStatus('generate', 'error', '設定タブで Claude APIキーを入力して保存してください');
    return;
  }

  setStatus('generate', 'loading', 'プロフィールを取得中...');
  $('generate-btn').disabled = true;
  $('result-section').style.display = 'none';

  let profileData;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    profileData = await getProfileSafe(tab);
  } catch (e) {
    setStatus('generate', 'error', 'プロフィールを取得できませんでした。ページを再読み込みして再度お試しください。');
    $('generate-btn').disabled = false;
    return;
  }

  if (!profileData || !profileData.success) {
    if (profileData && profileData.needsCandidateSelection) {
      setStatus('generate', 'error', '候補者カードを押して、右側にプロフィールを出してから実行してください');
    } else {
      setStatus('generate', 'error', 'プロフィール情報が取得できませんでした');
    }
    $('generate-btn').disabled = false;
    return;
  }

  // プロフィール本文が極端に短い、または職歴らしいキーワードを一切含まない
  // (ページ共通メニュー等の無関係なテキストを誤って抽出した)場合、AIに渡すと
  // 実在しない経歴をそれらしく作文してしまう(実機で確認済みの事故。文字数だけの
  // チェックだと「長いが中身がメニュー等のゴミ」なケースを見逃すため、キーワードの
  // 有無も併せて見る)。情報不足を明示してエラーにし、AIの作文に頼らないようにする
  const genProfileCheck = isLikelyProfileText(profileData.profileText || '');
  if (!genProfileCheck.ok) {
    setStatus('generate', 'error', `プロフィール情報を正しく取得できていません(${genProfileCheck.reason})。候補者の詳細画面を開いた状態で再度お試しください`);
    $('generate-btn').disabled = false;
    return;
  }

  // パーソナライズ文は、候補者の経歴だけから作る。求人（ポジション）は渡さない。
  // 経歴をほめる1文は、どの求人で送るかに関係なく同じでよい。求人名は前後の
  // 定型文（スカウト文面）に入る。以前は求人を渡しており、選んだ覚えのない求人
  // （隠れた選択欄の先頭）が渡されて、AIが「3DCGアーティスト職に関連する実績が
  // ないため作成できません」と断る事故が実機で起きた
  setStatus('generate', 'loading', `パーソナライズ文を生成中... (取得: ${(profileData.profileText || '').length}文字)`);

  try {
    const result = await generatePersonalizedLine(apiKey, profileData.profileText);
    $('result-text').textContent = result;
    $('result-section').style.display = 'block';
    setStatus('generate', 'success', '生成完了（候補者の経歴から作成） — コピーしてテンプレ冒頭に貼り付けてください');
  } catch (e) {
    // 前の候補者で作った文が残っていると、それをコピーしてしまうので消す
    $('result-text').textContent = '';
    $('result-section').style.display = 'none';
    setStatus('generate', 'error', e.personalizeSkipped ? e.message : `生成エラー: ${e.message}`);
  }

  $('generate-btn').disabled = false;
}

async function generatePersonalizedLine(apiKey, profileText) {
  apiKey = sanitizeApiKey(apiKey);

  const prompt = `あなたはハイクラスコンサル転職エージェントのアシスタントです。

以下の候補者プロフィールを読んで、スカウトメールに挿入するパーソナライズ文を1文で作成してください。

【挿入位置】
直前：「この度、貴方様のご経歴を拝見し、「〇〇」のポジションに高い親和性を感じ、ご連絡いたしました。」（〇〇には求人名が入る。この文では求人に触れず、候補者の経歴だけを書くこと）
直後：「当方の経験上、面接次第ではありますが、かなり高い確度で本ポジションにてオファーが出ると感じます。」

【最優先】プロフィールに数値で語れる実績（売上・予算達成率・前年比・受賞歴・マネジメント人数・取扱件数・登壇実績等）が書かれている場合は、必ずそれを具体的に盛り込むこと。抽象的な形容（「豊富な経験」「幅広く活躍」等）だけで済ませず、数字や固有の実績を優先する。数値の記載が無い場合のみ、職種・役割の具体性で補う。

【良い例】（書き方の手本。業種はプロフィールに合わせること）
・「証券リテール営業として個人予算を3年連続で120%超達成されつつ、支店マネジメントとして5名の育成も担われてきた点が印象的でした。」
・「基幹システムの刷新を12年にわたり担われ、直近はプロジェクトリーダーとして20名規模の体制で要件定義から本番移行までを完遂されてきた点が印象に残りました。」
・「化学メーカーの生産技術として歩留まりを3年で5ポイント改善され、設備投資の立案から現場の標準化まで一貫して組み立ててこられており、このポジションをはじめ幅広い可能性を感じております。」
・「設備部門での現場経験を土台に、経営企画では新規事業の収支計画の策定から関係部署の調整まで担われており、このポジションやその他にも多くの可能性があると感じます。」

【厳禁】
- 「〜でいらっしゃいます。」という断定で終わるのはNG
- 「まさに〜そのもの」「〜こそが〜」のような大げさな断言
- 「〜視座」「〜発想転換」「〜思考プロセス」のような仰々しい分析表現
- 「即戦力」「希少」などの評価語
- 「高い親和性を感じ」の繰り返し
- 「ぜひ〜」「お話しさせていただきたく」
- 「〇〇様」「田中様」など名前から書き始めること

【文末】
必ず「〜、このポジションをはじめ幅広い可能性があると感じます。」または「〜、このポジションやその他にも多くの可能性があると感じます。」のような形で締めること。

【ルール】
- 1文のみ。余計な前置き・説明・補足は一切不要
- 職歴・実績の描写から直接入る
- 丁寧だが重くなりすぎないトーン
- 「※」「---」で始まる注記・免責・説明文は絶対に出力しないこと
- 出力は1文のみ。それ以外は何も書かないこと

【作れないとき】
プロフィールに職歴・経験の情報がほとんど無く、経歴を作り話しないと書けないときだけは、パーソナライズ文を作らず、「${PERSONALIZE_SKIP_MARK}」で始めて、その後に理由を1文で書くこと（この場合だけは上のルールに従わなくてよい）。
経歴を作り話したり、断りの文やお詫びをパーソナライズ文の形で書いたりしてはいけない。

【候補者プロフィール】
${profileText}`;

  const data = await claudeFetch(apiKey, {
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 200,
    messages: [{ role: 'user', content: prompt }]
  });
  const text = data.content?.[0]?.text || '';
  if (!text) throw new Error('レスポンスが空でした');
  // Strip any appended footnotes (e.g. "---\n\n※プロフィールが..." added when profile data is thin)
  const cleaned = text
    .replace(/\s*---[\s\S]*$/, '')   // remove "---" separator and everything after
    .replace(/\s*※[\s\S]*$/, '')    // remove "※" footnote and everything after
    .trim()
    .replace(/^「/, '').replace(/」$/, '');
  // AIが「作れません」と断ってきたら、その文をパーソナライズ文として返さない
  // （personalize-guard.js）。実機で、断りの文がそのまま結果欄に入っていた
  const checked = checkPersonalizedLine(cleaned);
  if (!checked.ok) {
    const err = new Error(describePersonalizeSkip(checked.reason));
    err.personalizeSkipped = true;
    throw err;
  }
  return checked.text;
}

// ============================================================
// タブ2: ポジション提案
// ============================================================
$('suggest-btn').addEventListener('click', () => runSuggestPosition());

async function runSuggestPosition() {
  const apiKey = sanitizeApiKey($('api-key').value);
  if (!apiKey) {
    setStatus('suggest', 'error', '設定タブで Claude APIキーを入力して保存してください');
    return;
  }

  setStatus('suggest', 'loading', 'プロフィールを取得中...');
  $('suggest-btn').disabled = true;
  $('suggest-result').style.display = 'none';
  _usageTally = { calls: [], cost: 0, firmBreakdown: '', matchInfo: '', profileInfo: '', detailNote: '', firmExclusion: '' };

  let profileData;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    // 提案だけは職務経歴を長く取る。既定の2,500字では前職・前々職が切り落とされ、
    // 実機で「アクセンチュア戦略本部6年・営業変革5年超」が検索に渡っておらず、
    // 営業改革系と戦略系の求人が1件も提案されなかった
    profileData = await getProfileSafe(tab, { fullProfile: true });
  } catch (e) {
    setStatus('suggest', 'error', 'プロフィールを取得できませんでした。ページを再読み込みして再度お試しください。');
    $('suggest-btn').disabled = false;
    return;
  }

  if (!profileData || !profileData.success || !profileData.profileText) {
    if (profileData && profileData.needsCandidateSelection) {
      setStatus('suggest', 'error', '候補者カードを押して、右側にプロフィールを出してから実行してください');
    } else {
      setStatus('suggest', 'error', 'プロフィール情報が取得できませんでした');
    }
    $('suggest-btn').disabled = false;
    return;
  }

  // generatePersonalizedLineと同じ理由(情報不足・無関係テキストでのAI作文事故を防ぐ)の安全策
  const suggestProfileCheck = isLikelyProfileText(profileData.profileText || '');
  if (!suggestProfileCheck.ok) {
    setStatus('suggest', 'error', `プロフィール情報を正しく取得できていません(${suggestProfileCheck.reason})。候補者の詳細画面を開いた状態で再度お試しください`);
    $('suggest-btn').disabled = false;
    return;
  }

  setStatus('suggest', 'loading', 'ポジションを分析中...');

  try {
    const result = await suggestPosition(apiKey, profileData.profileText);
    renderSuggestion(result);
    $('suggest-result').style.display = 'block';
    setStatus('suggest', 'success', '分析完了');
  } catch (e) {
    setStatus('suggest', 'error', `分析エラー: ${e.message}`);
  }

  $('suggest-btn').disabled = false;
}

async function extractCandidateAttributes(apiKey, profileText) {
  const prompt = `以下の候補者プロフィールから転職提案に必要な属性を抽出してください。

【候補者プロフィール】
${profileText}

JSON形式のみで出力（コードブロック不要）:
{"current_role":"現在の役職","current_industry":"現職業界（例:SIer・コンサル・メーカー等）","company_size":"企業規模（大手・中堅・ベンチャー等）","experience_years":経験年数の整数,"key_skills":["スキル1","スキル2"],"estimated_grade":"推定グレード（例:Manager相当・Consultant相当）","transfer_axis":"転職軸（記載があれば。なければ職歴から推測）","strengths":"コンサルファームで活かせる最大の強み1文"}`;

  const data = await claudeFetch(apiKey, {
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 400,
    messages: [{ role: 'user', content: prompt }]
  }).catch(() => null);
  if (!data) return null;
  const text = (data.content?.[0]?.text || '').trim();
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try { return JSON.parse(match[0]); } catch (_) { return null; }
}

// 意味の近さで絞り込んで残す件数。この数だけ職務内容・応募要件つきで取り直し、
// 最後にAIが読んで順位を付ける。増やすほど取りこぼしは減るが、最後の1回に渡す
// 募集要件が増えて費用が上がる（30件で約$0.017）
const SHORTLIST_SIZE = 30;

async function suggestPosition(apiKey, profileText) {
  apiKey = sanitizeApiKey(apiKey);
  // 画面に一緒に出ている「こちらが送ったスカウト」は、候補者の経歴ではないので外す（firm-exclusion.js）。
  // 混ざると、紹介したファームを在籍歴と読んだり、スカウトの文面に近い求人を探したりしてしまう
  profileText = stripScoutHistory(profileText);

  // ポジションマスタの正は候補者管理システムのAPI。全ファーム・全件にURLと
  // 職務内容・応募要件が揃っている。ただし要件込みの全件は約4MBあってAIに
  // 渡しきれないため、まず軽量版（名称・ファーム・カテゴリ・勤務地のみ）で
  // 絞り込み、絞り込んだ分だけ要件付きで取り直す
  let all = [];
  try {
    setStatus('suggest', 'loading', 'ポジション情報を取得中...');
    const res = await chrome.runtime.sendMessage({ type: 'getPositionsCompact' });
    all = res?.positions || [];
    if (all.length === 0 && res?.error) {
      console.warn('[Snow-we] ポジション提案: API取得失敗', res.error);
    } else {
      console.log('[Snow-we] ポジション提案: APIから', all.length, '件取得');
    }
  } catch (_) {}

  // 候補者が在籍したことのあるファーム（現職・過去とも）のポジションは提案しない。
  // 判定と別名の対応表は firm-exclusion.js にまとめてある
  const formerFirms = detectFormerFirms(profileText);
  const dropFormer = list => excludeFormerFirmPositions(list, formerFirms).kept;
  if (formerFirms.length > 0) {
    const { kept, removed } = excludeFormerFirmPositions(all, formerFirms);
    all = kept;
    const note = describeFirmExclusion(formerFirms, removed.length);
    console.log('[Snow-we]', note);
    if (_usageTally) _usageTally.firmExclusion = note;
  }

  // Step 0: 候補者プロフィールを構造化抽出
  setStatus('suggest', 'loading', '候補者プロフィールを分析中...');
  const candidateAttrs = await extractCandidateAttributes(apiKey, profileText);

  // 一覧が1件も取れなかった場合だけ、画面のドロップダウンに並んでいる名称だけで
  // 判断する簡易経路に落ちる（募集要件を使えないので精度は落ちる）
  if (all.length === 0) {
    const positionListText = dropFormer(Array.from(document.querySelectorAll('#position-select option'))
      .map(o => o.value).filter(Boolean)).join('\n');
    setStatus('suggest', 'loading', 'ポジションを分析中...');
    const r = await suggestPositionSingleStep(apiKey, profileText, positionListText, candidateAttrs);
    r.suggestions = dropFormer(r.suggestions || []);
    return r;
  }

  // ── Step 1: 候補者の職務経歴に近い求人を、意味の近さで探す ──
  //
  // ここは元々「763件の求人名をAIに見せて15件選ばせる」処理だった。取りこぼしを
  // 防ぐ仕組みが無く、実機では化学・素材の候補者に対してアクセンチュア352件
  // （全体の46%）から1件も候補に上がらなかった。一覧はファーム名順のため
  // アクセンチュアが先頭352行を占めており、そこがまるごと読み飛ばされていた。
  // 語彙の辞書で機械的に採点する方式も試したが、求人名の多くは中身を表しておらず
  // （「戦略コンサルタント」等）、辞書に無い言い回しの候補者が落ちた。
  //
  // 候補者管理システム側で、求人を「どんな経歴の人に向いた仕事か」に要約して
  // ベクトル化してある。候補者の職務経歴も同じ方法でベクトルにして、意味の近さで
  // 全件と比べる。読み飛ばしが構造的に起きず、「需給調整」と「S&OP」のように
  // 言い方が違うだけで落ちることもない。中身がほぼ同じ求人（管理職版など）は
  // サーバー側で1件にまとめられる。
  // 検索に渡した職務経歴の長さも出す。短すぎる場合、ページからプロフィールを
  // 取り切れておらず、経歴の後半（前職・前々職）が検索に効いていない可能性がある
  console.log(`[Snow-we] 検索に使う職務経歴: ${profileText.length}文字`);
  // コンソールを開かないと分からない状態だったので、画面の診断にも出す。
  // 提案が0件だったとき、経歴を取り切れていないのかどうかがここで分かる
  if (_usageTally) {
    _usageTally.profileInfo = `検索に使った職務経歴: ${profileText.length.toLocaleString()}文字`
      + (profileText.length < 500 ? '（短すぎます。ページから経歴を取り切れていない可能性があります）' : '');
  }
  setStatus('suggest', 'loading', `${all.length}件から候補者に近い求人を検索中...`);
  let shortlist = [];
  let matchInfo = '';
  try {
    // 在籍歴のあるファームの求人は後で外すので、その分だけ多めに取っておく
    const res = await chrome.runtime.sendMessage({
      type: 'matchPositions',
      profileText,
      limit: formerFirms.length > 0 ? Math.min(100, SHORTLIST_SIZE * 2) : SHORTLIST_SIZE,
    });
    if (res?.ok && res.positions?.length) {
      shortlist = dropFormer(res.positions).slice(0, SHORTLIST_SIZE);
      matchInfo = `意味の近さで ${res.considered}件 → ${shortlist.length}件`;
      // 絞り込んだ30件をコンソールに出す。最終的に表示されるのは8件なので、
      // 提案に出てこない求人が「そもそも30件に入っていなかった」のか
      // 「30件には入ったがAIが選ばなかった」のかを、これで切り分けられる。
      // どちらなのかで直す場所がまったく変わる（検索側か、順位付けのプロンプト側か）
      console.log(
        `[Snow-we] 絞り込んだ${shortlist.length}件（この中から最終的に8件が選ばれます）:\n`
        + shortlist.map((p, i) => `${String(i + 1).padStart(2)}. ${(p.score ?? 0).toFixed(3)}  ${p.label}`).join('\n')
      );
    } else if (res?.error) {
      console.warn('[Snow-we] 求人の検索に失敗:', res.error);
      matchInfo = `求人の検索に失敗したため、AIに一覧から選ばせています（${res.error}）`;
    }
  } catch (e) {
    console.warn('[Snow-we] 求人の検索に失敗:', e.message);
    matchInfo = `求人の検索に失敗したため、AIに一覧から選ばせています（${e.message}）`;
  }
  if (_usageTally) _usageTally.matchInfo = matchInfo;

  // ── 退避：ベクトル検索が使えないときだけ、従来どおりAIに一覧から選ばせる ──
  // 精度は落ちるが（上記の取りこぼしが起きうる）、提案が出ないよりはよい
  if (shortlist.length === 0) {
  // ポジション名を書き写させると表記ゆれで照合できないため、行番号で返させる
  setStatus('suggest', 'loading', `Step1: ${all.length}件から候補を絞り込み中...`);
  const indexedList = all.map((p, i) => `${i}\t${p.firmJa}\t${p.matchText || p.title}`).join('\n');

  const step1Prompt = `あなたはハイクラスコンサル転職支援の専門エージェントです。募集ポジションはアクセンチュア・BIG4（デロイト・PwC・EY・KPMG）・ベイカレント等、複数のファームのものが混在しています。
以下の候補者プロフィールと募集ポジション一覧を照合し、最も合致しそうなポジションを上位15件選んでください。
一覧は「番号<TAB>ファーム名<TAB>ポジション名 / 領域」の形式です。
ポジション名の長さや詳しさはファームごとの記載ルールの違いによるもので、求人の良し悪しとは関係ありません。名前が短いポジションを不利に扱わないでください。

【募集ポジション一覧】
${indexedList}

【候補者プロフィール】
${profileText}

【重要】出力は番号のJSON配列のみ。説明・コードブロックは不要:
[12,45,301,...]`;

  const step1Data = await claudeFetch(apiKey, {
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 300,
    messages: [{ role: 'user', content: step1Prompt }]
  });
  const step1Text = (step1Data.content?.[0]?.text || '').trim();
  const arrMatch = step1Text.match(/\[[\s\S]*?\]/);
  if (arrMatch) {
    try {
      shortlist = JSON.parse(arrMatch[0]).map(n => all[Number(n)]).filter(Boolean).slice(0, 15);
    } catch (_) {}
  }
  }
  // 絞り込みでどのファームが残ったかを出す。0件のファームも必ず出すこと。
  // 「入っていない」ことが見えないと取りこぼしに気づけない。実際、この表示を
  // 0件込みにして初めて「アクセンチュア 0件（母数352件）」が見つかった
  if (shortlist.length > 0) {
    const shortCount = {};
    shortlist.forEach(p => { shortCount[p.firmJa] = (shortCount[p.firmJa] || 0) + 1; });
    const allCount = {};
    all.forEach(p => { allCount[p.firmJa] = (allCount[p.firmJa] || 0) + 1; });
    const breakdown = Object.entries(allCount)
      .sort((a, b) => b[1] - a[1])
      .map(([f, n]) => `${f} ${shortCount[f] || 0}件（母数${n}件）`)
      .join(' / ');
    console.log('[Snow-we] 絞り込み結果（ファーム別）:', breakdown);
    if (_usageTally) _usageTally.firmBreakdown = breakdown;
  }

  // 絞り込みに失敗した場合は、要件なしのまま全件の名称で判断する
  if (shortlist.length === 0) {
    setStatus('suggest', 'loading', 'ポジションを分析中...');
    const r = await suggestPositionSingleStep(apiKey, profileText, all.map(p => p.label).join('\n'), candidateAttrs);
    r.suggestions = dropFormer(r.suggestions || []);
    return r;
  }

  // ── Step 2: 絞り込んだ分だけ要件付きで取り直し、詳細ランキング ──
  setStatus('suggest', 'loading', `Step2: ${shortlist.length}件を詳細分析中...`);
  // 募集要件の取得に失敗しても提案自体は続けるが、黙って続けてはいけない。
  // 要件が無いとAIはポジション名だけで判断することになり、プロンプトが
  // 「募集要件を精読して合致するものだけ」と求めているため、結果が0件になる。
  // 実機でそうなり、画面には「分析完了」とだけ出て原因が分からなかった
  let detailed = shortlist;
  let detailNote = '';
  try {
    const detailRes = await chrome.runtime.sendMessage({
      type: 'getPositionDetails',
      ids: shortlist.map(p => p.id),
    });
    if (detailRes?.positions?.length) {
      detailed = detailRes.positions;
      const withReq = detailed.filter(p => p.description).length;
      if (withReq === 0) detailNote = `募集要件: ${detailed.length}件すべて空でした（ポジション名だけで判断しています）`;
      else if (withReq < detailed.length) detailNote = `募集要件: ${detailed.length}件中 ${withReq}件のみ取得できました`;
    } else {
      detailNote = `募集要件: 取得できませんでした（${detailRes?.error || '0件'}）。ポジション名だけで判断しています`;
    }
  } catch (e) {
    detailNote = `募集要件: 取得に失敗しました（${e.message}）。ポジション名だけで判断しています`;
  }
  if (detailNote && _usageTally) _usageTally.detailNote = detailNote;

  const detailList = detailed
    .map(p => p.description ? `${p.label}: ${p.description}` : p.label)
    .join('\n');
  const result = await suggestPositionSingleStep(apiKey, profileText, detailList, candidateAttrs);
  // AIが返す配列の順番をそのまま順位として表示していたため、スコア順に並んでいない
  // ことがあった（実機で「最推奨62点 / 次点48点 / 候補71点」と表示され、最高点が
  // 一番下に出ていた）。表示・初期選択の両方がスコアと食い違うので、ここで並べ替える
  (result.suggestions || []).sort((a, b) => (b.match_score || 0) - (a.match_score || 0));
  // 念のため最後にも外す（AIが一覧に無い名前を返した場合など）
  result.suggestions = dropFormer(result.suggestions || []);

  // 提案結果に求人URLとファーム名を紐づける。AIが返すのは表示名だけなので、
  // ここで元のポジションに突き合わせる
  const byLabel = new Map(detailed.map(p => [p.label, p]));
  (result.suggestions || []).forEach(s => {
    const p = byLabel.get(s.position)
      || detailed.find(d => d.title === s.position)
      || detailed.find(d => s.position && (d.label.includes(s.position) || s.position.includes(d.label)));
    if (p) {
      s.position = p.label;
      s.url = p.url || '';
      s.firmJa = p.firmJa || '';
    }
  });
  return result;
}

async function suggestPositionSingleStep(apiKey, profileText, positionListText, candidateAttrs = null) {
  const attrSection = candidateAttrs ? `
【候補者属性（構造化）】
- 現職: ${candidateAttrs.current_role || '不明'}（${candidateAttrs.current_industry || '不明'} / ${candidateAttrs.company_size || '不明'}）
- 経験年数: ${candidateAttrs.experience_years || '不明'}年
- 主要スキル: ${(candidateAttrs.key_skills || []).join('、') || '不明'}
- 推定グレード: ${candidateAttrs.estimated_grade || '不明'}
- 転職軸: ${candidateAttrs.transfer_axis || '不明'}
- 強み: ${candidateAttrs.strengths || '不明'}
` : '';

  const prompt = `あなたはコンサルファームへの転職支援を専門とするハイクラス転職エージェントです。募集ポジションはアクセンチュア・ベイカレント・BIG4（デロイト・PwC・EY・KPMG）等、複数のファームのものが混在しています。
候補者にスカウトを送る際、どのポジションで打てば「刺さるか」を判断してください。
${attrSection}
【判断の視点】
1. 候補者の推定グレード・経験年数に見合ったポジションか
2. 候補者の主要スキルと募集要件が具体的に合致しているか
3. 候補者の転職軸・強みが活かせるポジションか（転職軸が不明な場合は職歴から推測）
4. 「名前：募集要件」の形式の場合は必ず募集要件の内容を精読し、候補者のスキル・経験と照合すること

【重要ルール】
- 必ず【募集ポジション一覧】に記載されたポジション名をそのまま使用すること（コロン以前の部分のみ）
- 一覧にないポジション名は絶対に使用しないこと
- スコアは「このポジションで打ったら候補者に刺さる確度」として1〜100で評価すること
- 候補者の経験と募集要件が実質的に合致しているポジションのみ推薦すること

【募集ポジション一覧】
${positionListText}

【候補者プロフィール】
${profileText}

【出力する件数】
合致度の高い順に8件出してください。候補者に合うものが8件に満たない場合は、無理に埋めず合うものだけを出してください。

以下のJSON形式のみで出力してください（コードブロック・前置き・説明は一切不要）:
{"suggestions":[{"position":"ポジション名","match_score":90,"reason":"推奨理由を1文で記述"}]}
※必ず守ること: match_scoreの高い順に並べること。reasonは1文で簡潔に。ダブルクォート・改行・バックスラッシュを含めないこと。`;

  const data = await claudeFetch(apiKey, {
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 2500,
    messages: [{ role: 'user', content: prompt }]
  });
  const text = (data.content?.[0]?.text || '').trim();
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new Error('AIの応答からJSONを抽出できませんでした');
  const cleaned = jsonMatch[0]
    .replace(/[\r\n]+/g, ' ')
    .replace(/,(\s*[}\]])/g, '$1')
    .replace(/[\x00-\x1F\x7F]/g, ' ')
    .replace(/\s+/g, ' ');
  try {
    return JSON.parse(cleaned);
  } catch (e) {
    throw new Error(`JSON解析エラー（AIの応答形式が不正）: ${e.message}`);
  }
}

function renderSuggestion(result) {
  const container = $('suggest-cards');
  container.innerHTML = '';

  // 0件のときに何も出さないと、「分析完了」とだけ表示されて画面が空になる。
  // 実機でこの状態になり、動いていないのか合う求人が無いのか分からなかった
  if (!(result.suggestions || []).length) {
    const empty = document.createElement('div');
    empty.className = 'suggest-empty';
    empty.innerHTML = `
      <strong>合致するポジションが見つかりませんでした</strong>
      考えられる原因：
      <br>・職務経歴が十分に読み取れていない（下の診断で文字数を確認してください）
      <br>・募集要件を取得できず、ポジション名だけで判断している
      <br>・本当に合うポジションが無い
      <br><br>下の診断に「募集要件」の行が出ている場合は、そこが原因です。
    `;
    container.appendChild(empty);
    renderSuggestDiagnostics(container);
    return;
  }

  (result.suggestions || []).forEach((s, i) => {
    const score = s.match_score || 0;
    const card = document.createElement('div');
    card.className = 'suggest-card' + (i === 0 ? ' best' : '');
    const fit = score >= 80 ? ['high', '刺さる可能性 高'] : score >= 60 ? ['mid', '刺さる可能性 中'] : ['low', '参考程度'];
    const { company, title } = splitPositionName(s.position || '');
    card.innerHTML = `
      <div class="suggest-card-header">
        <span class="suggest-rank">${i === 0 ? 'いちばん合う' : `候補 ${i + 1}`}</span>
        <span class="suggest-score" aria-label="${score}点、${fit[1]}">
          <span class="suggest-score-num">${score}</span><span class="suggest-score-unit">点</span>
          <span class="suggest-fit ${fit[0]}">${fit[1]}</span>
        </span>
      </div>
      ${company ? `<div class="suggest-company">${escapeHtml(company)}</div>` : ''}
      <div class="suggest-position">${escapeHtml(title)}</div>
      <div class="suggest-reason">${escapeHtml(s.reason || '')}</div>
      <div class="suggest-actions">
        <button class="scout-template-btn" data-position="${escapeHtml(s.position || '')}">スカウト文面（全文）をコピー</button>
        <div class="suggest-sub">
          <button class="use-position-btn" data-position="${escapeHtml(s.position || '')}">このポジションで生成</button>
          ${s.url ? `<a class="suggest-url" href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">求人ページ ↗</a>` : ''}
        </div>
      </div>
    `;
    container.appendChild(card);

    // 提案されたポジションのスカウト文面を、その場で作ってコピーする。
    // パーソナライズ文は経歴だけから作るので求人に関係しないが、いま開いている
    // 候補者の文であることを確実にするため、毎回作り直す
    const tmplBtn = card.querySelector('.scout-template-btn');
    tmplBtn.addEventListener('click', async () => {
      await applySelectedPosition(s.position, { forGenerate: true });
      tmplBtn.disabled = true;
      tmplBtn.textContent = 'パーソナライズ文を生成中...';
      try {
        // 生成に失敗したとき、前の候補者・前のポジションで作った文が残っていると
        // それをそのままコピーしてしまうため、先に消してから生成する
        $('result-text').textContent = '';
        await runGenerate();
        const personalized = $('result-text').textContent.trim();
        if (!personalized) throw new Error('パーソナライズ文を生成できませんでした');
        tmplBtn.textContent = '文面を作成中...';
        const full = await buildFullTemplate(personalized, s.position);
        await navigator.clipboard.writeText(full.text);
        showTrackRecordWarning(full.trackRecordReview);
        // この画面からは上の知らせが見えないことがあるので、ボタンにも出す
        tmplBtn.textContent = full.trackRecordReview
          ? 'コピーしました（実績の数字が最新でないかもしれません。Scout の「設定 → 実績の数字」を見てください）'
          : 'コピーしました';
      } catch (e) {
        tmplBtn.textContent = `できませんでした：${e.message}`;
      }
      setTimeout(() => {
        tmplBtn.textContent = 'スカウト文面（全文）をコピー';
        tmplBtn.disabled = false;
      }, 3000);
    });

    card.querySelector('.use-position-btn').addEventListener('click', async () => {
      await applySelectedPosition(s.position, { forGenerate: true });
      document.querySelectorAll('.tab-btn')[0].click();
      const existing = $('result-text').textContent.trim();
      if (!existing) runGenerate();
    });
  });

  if (result.suggestions?.[0]) {
    applySelectedPosition(result.suggestions[0].position);
  }

  renderSuggestDiagnostics(container);
}

// 「会社名｜求人名」の形のポジション名を、会社名と求人名に分ける（区切りが無ければ全体を求人名に）
function splitPositionName(name) {
  const m = String(name).match(/^(.+?)\s*[｜|]\s*(.+)$/);
  return m ? { company: m[1].trim(), title: m[2].trim() } : { company: '', title: String(name) };
}

// 今回の分析にかかった費用と、絞り込みでどのファームが残ったかを結果の下に出す。
// コンソールを開かなくても、料金と偏りをその場で確認できるようにするため
function renderSuggestDiagnostics(container) {
  if (!_usageTally || _usageTally.calls.length === 0) return;
  const t = _usageTally;
  const totalIn = t.calls.reduce((s, c) => s + c.input, 0);
  const totalOut = t.calls.reduce((s, c) => s + c.output, 0);
  const perCall = t.calls
    .map((c, i) => `${i + 1}回目 入力${c.input.toLocaleString()} / 出力${c.output.toLocaleString()} / $${c.cost.toFixed(4)}`)
    .join('<br>');

  const el = document.createElement('div');
  el.className = 'diag-box';
  el.innerHTML = `
    <div class="diag-title">
      今回の分析: $${t.cost.toFixed(4)}（入力${totalIn.toLocaleString()} / 出力${totalOut.toLocaleString()}トークン）
    </div>
    <div>${perCall}</div>
    ${t.firmExclusion ? `<div class="diag-line diag-warn">${escapeHtml(t.firmExclusion)}</div>` : ''}
    ${t.matchInfo ? `<div class="diag-line">${escapeHtml(t.matchInfo)}</div>` : ''}
    ${t.profileInfo ? `<div class="diag-line">${escapeHtml(t.profileInfo)}</div>` : ''}
    ${t.detailNote ? `<div class="diag-line diag-warn">${escapeHtml(t.detailNote)}</div>` : ''}
    ${t.firmBreakdown ? `<div class="diag-line">絞り込み: ${escapeHtml(t.firmBreakdown)}</div>` : ''}
  `;
  container.appendChild(el);
}

// 文生成に使う求人。
//
// 以前は隠れた選択欄（#position-select、display:none で画面に出ていない）の値を
// そのまま使っていた。この欄は誰も操作できないのに、何も選んでいなければブラウザが
// 「一覧の先頭の求人」を選択中として返し、昔のポジション提案で選ばれた求人も
// 残り続ける。実機で、求人を選んでいないのに「3DCGアーティスト」向けとして生成され、
// AIが「3DCGアーティスト職に関連する実績の記載がないため作成できません」と返していた。
//
// いまは「ポジション提案」タブで人がボタン（このポジションで生成／スカウト文面をコピー）を
// 押したときだけ覚え、しかもそのときと同じ候補者の画面（同じURL）にいる間だけ使う。
// 別の候補者に移ったら求人の指定なしで作る
let _positionForGenerate = null; // { name, url }

async function currentTabUrl() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return (tab && tab.url) || '';
  } catch (_) { return ''; }
}

async function rememberPositionForGenerate(name) {
  _positionForGenerate = name ? { name, url: await currentTabUrl() } : null;
}

async function getPositionForGenerate() {
  if (!_positionForGenerate) return '';
  const url = await currentTabUrl();
  if (_positionForGenerate.url && url && _positionForGenerate.url !== url) {
    _positionForGenerate = null; // 別の候補者に移った
    return '';
  }
  return _positionForGenerate.name;
}

// 提案されたポジションを選択状態にする。
// selectへの代入ではchangeイベントが発火しないため、ドロップダウン用に登録した
// 保存処理が走らず、currentPosition（ページ側のインジケーターや記録が見ている値）
// が更新されないままになっていた。一覧に無いポジション名を代入すると選択が
// 空になってしまう点もここで吸収する
async function applySelectedPosition(name, { forGenerate = false } = {}) {
  if (!name) return;
  if (forGenerate) await rememberPositionForGenerate(name);
  const sel = $('position-select');
  if (!Array.from(sel.options).some(o => o.value === name)) {
    sel.appendChild(new Option(name, name));
  }
  sel.value = name;
  chrome.storage.local.set({ currentPosition: name });
}

// ============================================================
// タブ3: 一次選定（一括）
// ============================================================
$('batch-screening-btn').addEventListener('click', () => runBatchScreening());
$('auto-add-btn').addEventListener('click', () => runAutoAdd());
$('screening-btn').addEventListener('click', () => runScreening());

async function runBatchScreening() {
  const apiKey = sanitizeApiKey($('api-key').value);
  if (!apiKey) {
    setStatus('screening', 'error', '設定タブで Claude APIキーを入力して保存してください');
    return;
  }

  setStatus('screening', 'loading', '一覧の候補者カードを取得中...');
  $('batch-screening-btn').disabled = true;
  $('screening-result').style.display = 'none';

  let tab;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch (e) {
    setStatus('screening', 'error', 'タブを取得できませんでした');
    $('batch-screening-btn').disabled = false;
    return;
  }

  let batchData;
  try {
    batchData = await chrome.tabs.sendMessage(tab.id, { action: 'getBatchCandidates' });
  } catch (e) {
    setStatus('screening', 'error', '候補者カードを取得できませんでした。RDSの一覧画面で実行してください。');
    $('batch-screening-btn').disabled = false;
    return;
  }

  if (!batchData || !batchData.success || !batchData.cards || batchData.cards.length === 0) {
    setStatus('screening', 'error', '候補者カードが見つかりませんでした。画面を確認してください。');
    $('batch-screening-btn').disabled = false;
    return;
  }

  const count = batchData.cards.length;
  const chunks = Math.ceil(count / 80);

  const r = await chrome.storage.local.get(['screeningCriteria', 'gasSettings', 'currentPosition']);
  const criteria = r.screeningCriteria || {};
  const gas = r.gasSettings || {};
  const currentPosition = r.currentPosition || '';

  // ポジション要件をGASから取得（設定済みの場合）
  let posReq = '', companyCriteriaBatch = '';
  if (currentPosition) {
    const gasUrl = gas.positionUrl || gas.url || gas.dbUrl;
    if (gasUrl) {
      try {
        setStatus('screening', 'loading', 'ポジション要件を取得中...');
        const posRes = await fetch(gasUrl, {
          method: 'POST',
          body: JSON.stringify({ secret: gas.secret || 'snowwe2024', action: 'getPositionRequirements', position: currentPosition }),
        });
        const posData = await posRes.json();
        if (posData.ok && (posData.requirements || posData.companyCriteria)) {
          posReq = posData.requirements || '';
          companyCriteriaBatch = posData.companyCriteria || '';
        }
      } catch (_) {}
    }
  }

  setStatus('screening', 'loading', chunks > 1 ? `${count}人を${chunks}回に分けて判定中...` : `${count}人を判定中...`);

  try {
    const results = await runBatchScreeningAI(apiKey, batchData.cards, criteria, posReq, currentPosition, companyCriteriaBatch);
    await chrome.tabs.sendMessage(tab.id, { action: 'setBatchResults', results });

    const okCount = results.filter(r => r.overall === 'OK').length;
    const ngCount = results.filter(r => r.overall === 'NG').length;
    const warnCount = results.filter(r => r.overall === '要確認').length;

    setStatus('screening', 'success',
      `判定完了 ${count}人 — OK ${okCount}人・要確認 ${warnCount}人・NG ${ngCount}人`);
  } catch (e) {
    setStatus('screening', 'error', `判定エラー: ${e.message}`);
  }

  $('batch-screening-btn').disabled = false;
}

function buildStandardCriteria(ageIncome) {
  const ai = ageIncome || {};
  const v = (key, def) => ai[key] || def;
  return `【重要】以下の企業名・職歴に関するNG条件は、【候補者プロフィール】に記載されている候補者自身の実際の勤務先・経歴のみを見て判定すること。応募ポジションの依頼主企業名（【応募ポジション】セクション等に出てくる企業名）は候補者の職歴ではないため、絶対に判定材料にしないこと。
【ハードNG：以下は必ずNG（例外なし）】
- 職歴にアクセンチュアが含まれる → 即NG
- 職歴にベイカレントが含まれる → 即NG（例外：43歳以上かつ財務・経理・FP&A職歴あり → 要確認）
- 年収がプロフィールに明記されており、以下の閾値を下回る → 必ずNG（情報が明確な場合は「迷う」余地なし）。年収が幅（例：750〜1000万円）で記載されている場合は上限値で判断し、上限値が基準以上であればNGにしない。
  ・20代: ${v('age20s', 500)}万円未満
  ・30〜35歳: ${v('age30to35', 700)}万円未満
  ・36〜39歳: ${v('age36to39', 800)}万円未満
  ・40〜42歳: ${v('age40to42', 1000)}万円未満
  ・43〜45歳: ${v('age43to45', 1200)}万円未満
  ・46歳以上: ${v('age43to45', 1200)}万円以上かつ財務・経理・FP&A職歴があれば「要確認」、それ以外はNG

【要確認（ボーダーライン）】年収が閾値の+150万円以内
  ・43〜45歳: ${v('age43to45', 1200)}〜${v('age43to45', 1200)+150}万円
  ・40〜42歳: ${v('age40to42', 1000)}〜${v('age40to42', 1000)+100}万円
  ・36〜39歳: ${v('age36to39', 800)}〜${v('age36to39', 800)+100}万円
  ・30〜35歳: ${v('age30to35', 700)}〜${v('age30to35', 700)+100}万円

【その他の判定基準】
- 社格: 上場企業・大手グループ・知名度ある企業はOK。無名の零細企業のみNG。判断は現職のみで行い、過去の在籍企業の社格でNGにしない。
- 以下は必ずOKとして扱うこと：NTTグループ各社（NTT西日本・NTT東日本・NTTデータ・NTTコミュニケーションズ・NTTドコモ等）／JRグループ各社（JR東日本・JR西日本・JR東海・JR九州・JR北海道・JR四国等）／地域電力各社（東京電力・関西電力・中部電力・東北電力・九州電力・北海道電力・中国電力・四国電力・北陸電力等）／都市ガス会社（東京ガス・大阪ガス・東邦ガス・西部ガス等）／レバレジーズ（レバテック）・シフト
- 学歴: 国立大学・早慶上智・MARCHはOK。それ以外は社格・年収で補完されればOK
- 転職回数: 20代最大2社、30代最大3社、40代最大4社
- 不動産売買仲介・賃貸仲介の専業営業職、保険外交員専業のキャリアは「要確認」とする
- 年収が不明な場合・上記以外で迷う場合: OKとする`;
}

async function runBatchScreeningAI(apiKey, cards, criteria, posReq = '', positionName = '', companyCriteria = '') {
  apiKey = sanitizeApiKey(apiKey);
  const criteriaLines = buildCriteriaLines(criteria);
  const standardCriteria = buildStandardCriteria(criteria.ageIncome);
  const posSection = posReq ? `\n【応募ポジション：${positionName}（参考情報。必須スキル等との適合度はNG判定の根拠にしないこと）】\n${posReq.slice(0, 600)}\n` : '';
  const companySection = companyCriteria ? `\n【会社別採用基準（共通基準より優先）】\n${companyCriteria.slice(0, 600)}\n` : '';
  const CHUNK = 80; // 80人ずつ処理（出力トークン上限対策）

  const callChunk = async (chunk, offset) => {
    const candidateList = chunk.map((c, i) => {
      const age = c.age ? `${c.age}歳` : '';
      const income = c.incomeText ? `年収${c.incomeText}` : '';
      const meta = [age, income].filter(Boolean).join(' / ');
      return `候補者${offset + i + 1}: ${c.summary}${meta ? ` [${meta}]` : ''}`;
    }).join('\n');

    const prompt = `あなたは転職エージェントの一次選定アシスタントです。
${companySection}
以下の【選定基準】に照らして、各候補者を判定してください。
カード情報は概要のみです。年収・学歴など情報が読み取れない項目は「問題なし」として扱い、明確にNGと確認できる場合のみNGとしてください。迷う場合は必ずOKとしてください。
${posSection}
【選定基準】
${standardCriteria}
${criteriaLines ? '\n【追加条件】\n' + criteriaLines : ''}

【候補者一覧】
${candidateList}

各候補者について、判定理由（r）を15文字以内で簡潔に記述してください。NGの場合のみ、根拠となる候補者一覧本文からの引用（q）を12文字以内でそのまま書き写してください（要約・言い換え不可、OK/要確認の場合qは省略可）。
以下のJSON形式のみで出力してください（説明不要）:
{"results":[{"i":${offset + 1},"o":"OK","r":"理由"},{"i":${offset + 2},"o":"NG","r":"理由","q":"引用"}]}`;

    const data = await claudeFetch(apiKey, {
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 4000,
      messages: [{ role: 'user', content: prompt }]
    });
    const text = (data.content?.[0]?.text || '').trim();
    const clean = text.replace(/```json|```/g, '').trim();
    const jsonMatch = clean.match(/\{[\s\S]*\}/);
    let parsed;
    try { parsed = JSON.parse(jsonMatch ? jsonMatch[0] : clean); } catch {
      const fallback = [...clean.matchAll(/"o"\s*:\s*"([^"]+)"/g)].map(m => m[1]);
      return chunk.map((_, i) => ({ overall: fallback[i] || '要確認', reason: '' }));
    }
    return (parsed.results || []).map((r, i) => {
      let overall = r.overall || r.o || '要確認';
      let reason = r.reason || r.r || '';
      const quote = r.quote || r.q || '';
      // NG判定の根拠引用(q)が、実際に候補者本人のカード概要に存在するかを機械的に検証する。
      // 見当たらない場合（応募ポジション欄の依頼主企業名や基準にない独自解釈との混同等）は
      // 根拠のない判定とみなし、要確認へ格下げする。
      const summary = chunk[i]?.summary || '';
      const normalize = s => s.replace(/\s+/g, '');
      if (overall === 'NG') {
        const grounded = quote && quote.length >= 3 && normalize(summary).includes(normalize(quote));
        if (!grounded) {
          overall = '要確認';
          reason = `[要確認:根拠不明] ${reason}`;
        }
      }
      return { overall, reason };
    });
  };

  const allResults = [];
  for (let i = 0; i < cards.length; i += CHUNK) {
    const chunk = cards.slice(i, i + CHUNK);
    const chunkResults = await callChunk(chunk, i);
    allResults.push(...chunkResults);
  }
  return allResults;
}

function buildCriteriaLines(criteria) {
  const lines = [];
  if (criteria.ageMin || criteria.ageMax) {
    const min = criteria.ageMin ? `${criteria.ageMin}歳以上` : '';
    const max = criteria.ageMax ? `${criteria.ageMax}歳以下` : '';
    lines.push(`- 年齢: ${[min, max].filter(Boolean).join('かつ')}`);
  }
  const tiers = (criteria.companyTiers || []).filter(t => t && t !== '不問');
  if (tiers.length > 0) {
    lines.push(`- 社格条件: 現職が${tiers.join('・')}のいずれかであること。いずれにも当てはまらない場合はNG`);
  }
  if (criteria.educationReq && criteria.educationReq !== '不問') {
    lines.push(`- 学歴条件: ${criteria.educationReq}を満たすこと`);
  }
  if (criteria.minTenure) lines.push(`- 在籍期間: 過去の全職歴を含め、${criteria.minTenure}年未満の在籍が明確に確認できる場合のみNG。在籍期間が不明・記載なしの場合はOKとして扱う`);
  if (criteria.requiredKeywords) lines.push(`- 必須経験: ${criteria.requiredKeywords}`);
  if (criteria.excludeCompanies) lines.push(`- 除外企業: 職歴に${criteria.excludeCompanies}のいずれかが含まれる場合は過去・現職問わず即NG`);
  if (criteria.excludeKeywords) lines.push(`- 除外: ${criteria.excludeKeywords}`);
  return lines.join('\n');
}

async function runAutoAdd() {
  const apiKey = sanitizeApiKey($('api-key').value);
  if (!apiKey) {
    setStatus('screening', 'error', '設定タブで Claude APIキーを入力して保存してください');
    return;
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  $('auto-add-btn').disabled = true;
  setStatus('screening', 'loading', '自動リスト追加を始めます…');
  try {
    await chrome.tabs.sendMessage(tab.id, { action: 'triggerAutoAdd' });
    setStatus('screening', 'loading', '実行中です。進み具合はページ上で確かめてください');
    setTimeout(() => { $('auto-add-btn').disabled = false; }, 3000);
  } catch (e) {
    setStatus('screening', 'error', '一覧ページで実行してください');
    $('auto-add-btn').disabled = false;
  }
}

async function runScreening() {
  const apiKey = sanitizeApiKey($('api-key').value);
  if (!apiKey) {
    setStatus('screening', 'error', '設定タブで Claude APIキーを入力して保存してください');
    return;
  }

  setStatus('screening', 'loading', 'プロフィールを取得中...');
  $('screening-btn').disabled = true;
  $('screening-result').style.display = 'none';
  $('screening-feedback').style.display = 'none';

  let tab;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch (e) {
    setStatus('screening', 'error', 'タブを取得できませんでした');
    $('screening-btn').disabled = false;
    return;
  }

  // 判定中バッジを表示
  chrome.tabs.sendMessage(tab.id, { action: 'showBadgeChecking' }).catch(() => {});

  let profileData;
  try {
    profileData = await getProfileSafe(tab);
  } catch (e) {
    setStatus('screening', 'error', 'プロフィールを取得できませんでした。ページを再読み込みして再度お試しください。');
    $('screening-btn').disabled = false;
    return;
  }

  if (!profileData || !profileData.success) {
    chrome.tabs.sendMessage(tab.id, { action: 'clearBadge' }).catch(() => {});
    if (profileData && profileData.needsCandidateSelection) {
      setStatus('screening', 'error', '候補者カードを押して、右側にプロフィールを出してから実行してください');
    } else {
      setStatus('screening', 'error', 'プロフィール情報が取得できませんでした');
    }
    $('screening-btn').disabled = false;
    return;
  }

  const r = await chrome.storage.local.get(['screeningCriteria', 'gasSettings', 'currentPosition']);
  const criteria = r.screeningCriteria || {};
  const gas = r.gasSettings || {};
  const currentPosition = r.currentPosition || '';
  let posReq = '', companyCriteriaScreen = '';
  if (currentPosition) {
    const gasUrl = gas.positionUrl || gas.url || gas.dbUrl;
    if (gasUrl) {
      try {
        const posRes = await fetch(gasUrl, {
          method: 'POST',
          body: JSON.stringify({ secret: gas.secret || 'snowwe2024', action: 'getPositionRequirements', position: currentPosition }),
        });
        const posData = await posRes.json();
        if (posData.ok && (posData.requirements || posData.companyCriteria)) {
          posReq = posData.requirements || '';
          companyCriteriaScreen = posData.companyCriteria || '';
        }
      } catch (_) {}
    }
  }

  setStatus('screening', 'loading', '選定基準と照合中...');

  try {
    const result = await runScreeningAI(apiKey, profileData.profileText, criteria, posReq, currentPosition, companyCriteriaScreen);
    renderScreeningResult(result);
    $('screening-result').style.display = 'block';

    // 結果バッジをカードに表示（訂正ボタン用にprofileSummary/reasonも渡す）
    const profileSummary = profileData.profileText
      .split('\n').map(l => l.trim()).filter(Boolean).slice(0, 12).join(' / ').substring(0, 200);
    chrome.tabs.sendMessage(tab.id, {
      action: 'showBadgeResult',
      overall: result.overall,
      reason: result.comment || '',
      profileSummary,
    }).catch(() => {});

    // ポップアップ側にも訂正ボタンを表示（doda-x等、ページ遷移でオンページの
    // バッジが消えて訂正できなくなる媒体でも、ここから確実に記録できるようにする）
    renderFeedbackButtons(result.overall, profileSummary, platformFromHostname(profileData.hostname));

    const overall = result.overall;
    if (overall === 'OK') {
      setStatus('screening', 'success', '判定完了 — 基準をクリアしています');
    } else if (overall === 'NG') {
      setStatus('screening', 'error', '判定完了 — 基準を満たしていません');
    } else {
      setStatus('screening', 'idle', '判定完了 — 要確認項目があります');
    }
  } catch (e) {
    chrome.tabs.sendMessage(tab.id, { action: 'clearBadge' }).catch(() => {});
    setStatus('screening', 'error', `判定エラー: ${e.message}`);
  }

  $('screening-btn').disabled = false;
}

async function runScreeningAI(apiKey, profileText, criteria, posReq = '', positionName = '', companyCriteria = '') {
  apiKey = sanitizeApiKey(apiKey);
  const criteriaText = buildCriteriaLines(criteria);
  const posSection = posReq ? `\n【応募ポジション：${positionName}（参考情報。必須スキル等との適合度はNG判定の根拠にしないこと）】\n${posReq.slice(0, 600)}\n` : '';
  const companySection = companyCriteria ? `\n【会社別採用基準（共通基準より優先）】\n${companyCriteria.slice(0, 600)}\n` : '';

  // 年齢はAIの自由読解に任せると誤読・誤比較が起きるため、コード側で確実に抽出して明示する
  const ageMatch = profileText.match(/(\d{2,3})歳/);
  const ageNote = ageMatch
    ? `\n【候補者の年齢（自動抽出・正）】${ageMatch[1]}歳 ※年齢条件の判定は必ずこの数値を使うこと。プロフィール本文中の勤続年数・経験年数・西暦等、他の数字と混同しないこと。`
    : '';

  const prompt = `あなたは転職エージェントの一次選定アシスタントです。
${companySection}
以下の【選定基準】と【候補者プロフィール】を照合し、各基準について候補者がクリアしているかを判定してください。
プロフィールに情報が記載されていない項目は「情報なし」として扱ってください。
${posSection}
【選定基準】
${buildStandardCriteria(criteria.ageIncome)}
${criteriaText ? '\n【追加条件】\n' + criteriaText : ''}
${ageNote}
【候補者プロフィール】
${profileText}

以下のJSON形式のみで出力してください（説明・前置き不要）:
{
  "candidate": {
    "age": "プロフィールから読み取った年齢（例: 43歳）。不明な場合は空文字",
    "income": "現在年収（例: 1100〜1200万円）。不明な場合は空文字",
    "current_company": "直近の在籍企業名。不明な場合は空文字",
    "education": "最終学歴の学校名。不明な場合は空文字",
    "experience_years": "社会人経験年数（例: 約15年）。不明な場合は空文字"
  },
  "overall": "OK" | "NG" | "要確認",
  "criteria": [
    {
      "name": "判定項目名",
      "result": "OK" | "NG" | "情報なし",
      "detail": "判定根拠を1文で（プロフィールから読み取れた具体的な情報を含める）",
      "quote": "resultがNGの場合、根拠となる【候補者プロフィール】本文からの引用を20字以内でそのまま書き写す（要約・言い換え・応募ポジション欄からの引用は不可）。それ以外は空文字"
    }
  ],
  "comment": "総合的なコメントを2〜3文で。スカウトを打つべきかどうかの所見を含める。"
}`;

  const data = await claudeFetch(apiKey, {
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 800,
    messages: [{ role: 'user', content: prompt }]
  });
  const text = (data.content?.[0]?.text || '').trim();
  const clean = text.replace(/```json|```/g, '').trim();
  const jsonMatch = clean.match(/\{[\s\S]*\}/);
  let parsed;
  try { parsed = JSON.parse(jsonMatch ? jsonMatch[0] : clean); } catch {
    throw new Error('JSON解析エラー（AIの応答形式が不正）: ' + clean.substring(0, 100));
  }

  // NG判定した各criteria項目のquote（根拠引用）が、実際に候補者プロフィール本文に
  // 存在するかを機械的に検証する。NG項目が1つ以上あるのに、いずれのquoteも本文に
  // 見当たらない場合は根拠のない判定（応募ポジション欄との混同・基準にない独自解釈等）
  // とみなし、要確認へ格下げする。
  if (parsed.overall === 'NG') {
    const normalize = s => s.replace(/\s+/g, '');
    const normProfile = normalize(profileText);
    const ngCriteria = (parsed.criteria || []).filter(c => c.result === 'NG');
    const hasGroundedNG = ngCriteria.some(c => c.quote && c.quote.length >= 3 && normProfile.includes(normalize(c.quote)));
    if (ngCriteria.length > 0 && !hasGroundedNG) {
      console.warn('[Snow-we] NG判定の根拠引用が候補者プロフィールに見当たらない → 要確認に修正:', ngCriteria);
      parsed.overall = '要確認';
      parsed.comment = `[要確認: NG判定の根拠となる引用が候補者プロフィールに見当たりません] ${parsed.comment || ''}`;
    }
  }

  return parsed;
}

function renderScreeningResult(result) {
  // 候補者サマリーカード
  const card = $('candidate-card');
  const c = result.candidate || {};
  const fields = [
    { name: '年齢',   value: c.age },
    { name: '年収',   value: c.income },
    { name: '直近',   value: c.current_company },
    { name: '学歴',   value: c.education },
    { name: '経験',   value: c.experience_years },
  ].filter(f => f.name);

  card.innerHTML = `
    <div class="candidate-card">
      <div class="candidate-card-label">AIが読み取った候補者情報</div>
      <div class="candidate-fields">
        ${fields.map(f => `
          <div class="candidate-field">
            <span class="candidate-field-name">${escapeHtml(f.name)}</span>
            <span class="candidate-field-value ${f.value ? '' : 'unknown'}">${f.value ? escapeHtml(f.value) : '情報なし'}</span>
          </div>
        `).join('')}
      </div>
    </div>
  `;

  // 総合判定バッジ
  const badgeWrap = $('overall-badge-wrap');
  const overall = result.overall || '要確認';
  const criteria = result.criteria || [];
  const okCount = criteria.filter(c => c.result === 'OK').length;
  const totalCount = criteria.filter(c => c.result !== '情報なし').length;
  const pct = totalCount > 0 ? Math.round((okCount / totalCount) * 100) : 0;

  const bannerClass = overall === 'OK' ? 'ok' : overall === 'NG' ? 'ng' : 'warn';
  const verdictText = overall === 'OK' ? 'スカウト推奨' : overall === 'NG' ? 'スカウト見送り' : '要確認';

  badgeWrap.innerHTML = `
    <div class="overall-banner ${bannerClass}">
      <div class="overall-icon" aria-hidden="true"></div>
      <div class="overall-text">
        <div class="overall-label">総合判定</div>
        <div class="overall-verdict">${verdictText}</div>
        <div class="overall-score">${okCount} / ${criteria.length} 項目クリア</div>
      </div>
    </div>
    <div class="score-bar-wrap">
      <div class="score-bar-track">
        <div class="score-bar-fill ${bannerClass}" style="width:${pct}%"></div>
      </div>
    </div>
  `;

  // 各基準（NG → 情報なし → OK の順に並べて視認性を上げる）
  const sorted = [...criteria].sort((a, b) => {
    const order = { 'NG': 0, '情報なし': 1, 'OK': 2 };
    return (order[a.result] ?? 1) - (order[b.result] ?? 1);
  });

  const list = $('criteria-list');
  list.innerHTML = '';
  sorted.forEach(c => {
    const rowClass = c.result === 'OK' ? 'ok' : c.result === 'NG' ? 'ng' : 'skip';
    const icon = c.result === 'OK' ? '○' : c.result === 'NG' ? '×' : '－';
    const row = document.createElement('div');
    row.className = `criterion-row ${rowClass}`;
    row.innerHTML = `
      <span class="criterion-icon" aria-label="${escapeHtml(c.result || '情報なし')}">${icon}</span>
      <div class="criterion-body">
        <div class="criterion-name">${escapeHtml(c.name || '')}</div>
        <div class="criterion-detail">${escapeHtml(c.detail || '')}</div>
      </div>
    `;
    list.appendChild(row);
  });

  // コメント
  $('screening-comment').textContent = result.comment || '';
}

// ============================================================
// APIキー接続テスト
// ============================================================
// ポジションAPIの接続テスト。入力中のトークンをその場で保存してから叩くので、
// 「設定を保存」を押し忘れたまま失敗する、という分かりにくい状態にならない
$('positions-api-test-btn').addEventListener('click', async () => {
  const resultEl = $('positions-api-test-result');
  resultEl.style.display = 'block';
  setResult(resultEl, null);
  resultEl.textContent = '接続中…';

  // 空欄のままでも、拡張機能に埋め込まれた既定トークンで試せるようにする
  const token = $('positions-api-token').value.trim();

  try {
    await chrome.storage.local.set({ positionsApiToken: token });
    await chrome.storage.local.remove(['positionsCache']);
    const res = await chrome.runtime.sendMessage({ type: 'getPositionsCompact', forceRefresh: true });
    const positions = res?.positions || [];
    if (positions.length === 0) {
      setResult(resultEl, 'ng', `取れませんでした：${res?.error || '応答が0件'}`);
      return;
    }
    const byFirm = {};
    positions.forEach(p => { byFirm[p.firmJa || '不明'] = (byFirm[p.firmJa || '不明'] || 0) + 1; });
    const breakdown = Object.entries(byFirm)
      .sort((a, b) => b[1] - a[1])
      .map(([f, n]) => `${f} ${n}`)
      .join(' / ');
    setResult(resultEl, 'ok', `${positions.length}件 取れました（${breakdown}）`);
  } catch (e) {
    setResult(resultEl, 'ng', `取れませんでした：${e.message}`);
  }
});

$('api-test-btn').addEventListener('click', async () => {
  const apiKey = sanitizeApiKey($('api-key').value);
  const resultEl = $('api-test-result');
  resultEl.style.display = 'block';
  setResult(resultEl, null);
  resultEl.textContent = '接続中...';

  if (!apiKey) {
    resultEl.textContent = 'APIキーが入っていません';
    return;
  }

  resultEl.textContent = `送信キー: "${apiKey.substring(0, 12)}..." (${apiKey.length}文字)`;

  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true'
      },
      body: JSON.stringify({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 10,
        messages: [{ role: 'user', content: 'hi' }]
      })
    });

    const data = await response.json();
    await recordApiCost('claude-haiku-4-5-20251001', data.usage);
    if (response.ok) {
      setResult(resultEl, 'ok', 'つながりました');
    } else {
      setResult(resultEl, 'ng', `つながりませんでした（${response.status}）：${JSON.stringify(data.error || data)}`);
    }
  } catch (e) {
    setResult(resultEl, 'ng', `通信できませんでした：${e.message}`);
  }
});

// ============================================================
// チーム設定コード（生成・適用）
// ============================================================
$('generate-setup-code-btn').addEventListener('click', () => {
  const data = {
    url: $('gas-url').value.trim(),
    dbUrl: $('gas-db-url').value.trim(),
    secret: $('gas-secret').value.trim(),
    positionUrl: $('position-gas-url').value.trim(),
    recruiter: $('gas-recruiter').value.trim(),
  };
  const msg = $('setup-code-msg');
  const showMsg = (text, state) => { setResult(msg, state, text); msg.style.display = 'block'; };
  if (!data.url && !data.dbUrl) {
    showMsg('GAS の URL が入っていません', 'ng');
    return;
  }
  try {
    const encoded = btoa(encodeURIComponent(JSON.stringify(data)));
    $('setup-code-input').value = 'snow1:' + encoded;
    showMsg('コードを作りました。コピーして Slack で共有してください', 'ok');
  } catch (e) {
    showMsg('作れませんでした：' + e.message, 'ng');
  }
});

$('apply-setup-code-btn').addEventListener('click', () => {
  const code = $('setup-code-input').value.trim();
  const msg = $('setup-code-msg');
  const showMsg = (text, state) => { setResult(msg, state, text); msg.style.display = 'block'; };
  if (!code) {
    showMsg('コードを入力してください', 'ng');
    return;
  }
  if (!code.startsWith('snow1:')) {
    showMsg('使えないコードです（snow1: で始まるものを貼ってください）', 'ng');
    return;
  }
  try {
    const data = JSON.parse(decodeURIComponent(atob(code.slice(6))));
    if (data.url)         $('gas-url').value = data.url;
    if (data.dbUrl)       $('gas-db-url').value = data.dbUrl;
    if (data.secret)      $('gas-secret').value = data.secret;
    if (data.positionUrl) $('position-gas-url').value = data.positionUrl;
    if (data.recruiter)   $('gas-recruiter').value = data.recruiter;
    showMsg('入れました。「設定を保存」を押して確定してください', 'ok');
  } catch (e) {
    showMsg('コードを読めませんでした：' + e.message, 'ng');
  }
});

// ============================================================
// デバッグ
// ============================================================
$('debug-btn').addEventListener('click', async () => {
  setStatus('generate', 'loading', 'DOM情報を取得中...');
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const result = await chrome.tabs.sendMessage(tab.id, { action: 'debugDOM' });
    if (result && result.success) {
      const info = result.info;
      const msg = [
        `URL: ${info.url}`,
        `詳細パネル検出: ${info.detailPanelFound ? '成功' : '失敗'}`,
        `セレクターヒット数:`,
        ...Object.entries(info.selectorHits).map(([k,v]) => `  ${k}: ${v}件`),
        `見出し: ${info.headings.join(' / ') || 'なし'}`,
        `取得テキスト冒頭: ${info.previewText}`
      ].join('\n');
      $('debug-output').textContent = msg;
      $('debug-section').style.display = 'block';
      setStatus('generate', 'idle', 'デバッグ情報を取得しました（下記参照）');
    }
  } catch (e) {
    setStatus('generate', 'error', `エラー: ${e.message}`);
  }
});

// ============================================================
// 会社の Google アカウントでのログイン（処理は background.js）
// ============================================================
async function refreshLoginBar() {
  const status = $('login-status'), loginBtn = $('login-btn'), logoutBtn = $('logout-btn');
  if (!status) return;
  let st = { loggedIn: false, email: null };
  try { st = (await chrome.runtime.sendMessage({ type: 'getSupabaseAuthStatus' })) || st; } catch (_) {}
  if (st.loggedIn) {
    status.textContent = `ログイン中: ${st.email}`;
    loginBtn.style.display = 'none';
    logoutBtn.style.display = '';
  } else {
    status.textContent = '未ログイン';
    loginBtn.style.display = '';
    logoutBtn.style.display = 'none';
  }
  lockRecruiterToAccount(st);
  lockUntilLogin(st);
}

// 担当者名の選択肢を STAFF_BY_ACCOUNT_NAME（staff-from-account.js）の名前から作る。
// 同じ名前が別のローマ字で何度も出てくる（yuki / yuuki）ので、重複は1つにする
function fillRecruiterOptions() {
  const select = $('gas-recruiter');
  if (!select || typeof STAFF_BY_ACCOUNT_NAME === 'undefined') return;
  const names = [...new Set(Object.values(STAFF_BY_ACCOUNT_NAME))];
  const have = new Set([...select.options].map(o => o.value));
  names.forEach(n => { if (!have.has(n)) select.appendChild(new Option(n, n)); });
}

// ログインしていないあいだは、ログインの欄以外を隠す（ログインを必須にする）
function lockUntilLogin(st) {
  const required = !(st && st.loggedIn);
  document.body.classList.toggle('login-required', required);
  const gate = $('login-gate');
  if (gate) gate.style.display = required ? '' : 'none';
}

// ログイン中は、担当者名をアカウントから決めた名前にして、手では変えられなくする（staff-from-account.js）。
// ほかの人の名前を選んだまま送ると、その人の送信として記録されてしまうため
function lockRecruiterToAccount(st) {
  const select = $('gas-recruiter'), note = $('gas-recruiter-note');
  if (!select) return;
  const name = st && st.loggedIn ? (st.staffName || '') : '';
  if (name) {
    // 一覧に無い新しい人の名前（ローマ字から決めた名前）も選べるように足す
    if (![...select.options].some(o => o.value === name)) select.appendChild(new Option(name, name));
    select.value = name;
    select.disabled = true;
    if (note) note.textContent = `会社のアカウント（${st.email}）から自動で決まります`;
  } else {
    select.disabled = false;
    if (note) {
      note.textContent = st && st.loggedIn
        ? 'このアカウントからは名前を決められませんでした。自分の名前を選んでください'
        : '上の「会社のGoogleでログイン」を押すと、自動で決まります';
    }
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const loginBtn = $('login-btn'), logoutBtn = $('logout-btn'), errBox = $('login-error');
  if (!loginBtn) return;
  refreshLoginBar();
  loginBtn.addEventListener('click', async () => {
    errBox.style.display = 'none';
    loginBtn.disabled = true;
    try {
      const r = await chrome.runtime.sendMessage({ type: 'supabaseLogin' });
      if (!r || !r.ok) throw new Error((r && r.error) || 'ログインに失敗しました');
    } catch (e) {
      errBox.textContent = e.message || String(e);
      errBox.style.display = '';
    } finally {
      loginBtn.disabled = false;
      refreshLoginBar();
      reloadSharedFields().catch(() => {});
    }
  });
  logoutBtn.addEventListener('click', async () => {
    try { await chrome.runtime.sendMessage({ type: 'supabaseLogout' }); } catch (_) {}
    refreshLoginBar();
  });
});

// ログインで会社の共有設定が入ったら、開いている設定タブの欄にも出す（空の欄だけ）
async function reloadSharedFields() {
  const r = await chrome.storage.local.get(['apiKey', 'gasSettings']);
  const g = r.gasSettings || {};
  if (r.apiKey && !$('api-key').value) $('api-key').value = r.apiKey;
  if (g.url && !$('gas-url').value) $('gas-url').value = g.url;
  if (g.secret && !$('gas-secret').value) $('gas-secret').value = g.secret;
}

function escapeHtml(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// ============================================================
// 承認待ちリスト（AIが星をつけた候補者の人間レビュー画面）
// ============================================================
const PLATFORM_LABELS = { bizreach: 'Bizreach', rds: 'RDS', dodax: 'Doda X', ambi: 'AMBI', green: 'Green', mynavi: 'Mynavi' };

async function fetchPendingScoutQueue() {
  const res = await supabaseUserFetch(
    `${SUPABASE_URL}/rest/v1/scout_queue?status=eq.pending_review&order=created_at.desc&limit=100`
  );
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

async function updateScoutQueueEntry(id, patch) {
  const res = await supabaseUserFetch(`${SUPABASE_URL}/rest/v1/scout_queue?id=eq.${id}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error(await res.text());
}

// 承認待ちレビュー中に候補者を何件も「検討中リストを開く」で確認していくと、部屋（room_url）が
// 違うたびに新しいタブが増え続けてタブが埋まってしまうという指摘があった。レビュー専用の
// タブを1つだけ使い回すようにする：同じ部屋ならメッセージで探索し直すだけ、違う部屋なら
// そのタブごと新しいURLへ遷移させる（実ページ遷移になるのでcontent.js側のload時トリガーが
// 正しく働く）。タブIDはpopupを開き直しても引き継げるようchrome.storage.localに保存する。
async function snowweOpenOrReuseFindTab(roomUrl, targetUrl, find) {
  const stored = await chrome.storage.local.get(['snowweFindTabId']);
  let existing = null;
  if (stored.snowweFindTabId) {
    try {
      existing = await chrome.tabs.get(stored.snowweFindTabId);
    } catch (_) {
      existing = null; // タブが閉じられていた
    }
  }

  if (existing) {
    const sameRoom = existing.url && existing.url.split('#')[0] === roomUrl;
    if (sameRoom) {
      // 同じ部屋の別候補者：URLのhashだけ書き換えてもSPAの同一ページ内遷移になり
      // ページロードが発生しない（content.js側のトリガーが再実行されない）ため、
      // メッセージ経由で直接探索をやり直す
      if (find) {
        chrome.tabs.sendMessage(existing.id, { action: 'snowweFindCandidate', params: JSON.parse(find) }, () => {
          void chrome.runtime.lastError; // 応答が無くても無視（ページ未読み込み等）
        });
      }
    } else {
      // 違う部屋：タブごと新しいURLへ遷移させる（実ページ遷移なのでcontent.js側の
      // load時トリガーがhashを読み取って自動的に探索する）
      chrome.tabs.update(existing.id, { url: targetUrl }).catch(() => {});
    }
    // ここでactive:trueにはしない。PR #18で対策したのと同じ理由（タブがアクティブになった
    // 瞬間にポップアップが自動的に閉じる）で承認待ちリストの続きを見失う事故が再発するため
    return;
  }

  const newTab = await chrome.tabs.create({ url: targetUrl, active: false });
  await chrome.storage.local.set({ snowweFindTabId: newTab.id });
}

// 承認待ちキューは全チームメンバー分が混在して表示されるため、担当者で絞り込めないと
// 見づらいという指摘を受けて追加。フィルターの切り替えだけなら再取得せず即座に
// 反映できるよう、直近取得分をキャッシュしておく
let _approvalAllRows = [];
let _approvalPositions = [];

async function renderApprovalQueue() {
  const listEl = $('approval-list');
  const countEl = $('approval-count-label');
  listEl.innerHTML = '<div class="empty">読み込み中...</div>';

  let rows, positions;
  try {
    [rows, positions] = await Promise.all([
      fetchPendingScoutQueue(),
      chrome.runtime.sendMessage({ type: 'getPositionList' }).then(r => r?.positions || []).catch(() => []),
    ]);
  } catch (e) {
    listEl.innerHTML = `<div class="empty" style="color:var(--ng);">読み込み失敗: ${escapeHtml(e.message || '')}</div>`;
    countEl.textContent = '';
    return;
  }

  _approvalAllRows = rows;
  _approvalPositions = positions;

  // 担当者フィルターの選択肢を、実際に承認待ちにいる担当者名から組み立てる。
  // 前回選んでいた担当者がまだ選択肢にいれば維持し、初回は自分の名前
  // （設定済みなら）をデフォルトにする（「全員」を見たい場合は手動で切り替える）
  const filterSelect = $('approval-recruiter-filter');
  const recruiters = Array.from(new Set(rows.map(r => (r.recruiter || '').trim()).filter(Boolean))).sort();
  const prevValue = filterSelect.value;
  const { recruiterName } = await chrome.storage.local.get(['recruiterName']).catch(() => ({}));
  const recruitersHtml = recruiters.map(r => `<option value="${escapeHtml(r)}">${escapeHtml(r)}</option>`).join('');
  filterSelect.innerHTML = `<option value="">全員</option>${recruitersHtml}`;
  if (recruiters.includes(prevValue)) {
    filterSelect.value = prevValue;
  } else if (recruiterName && recruiters.includes(recruiterName)) {
    filterSelect.value = recruiterName;
  }

  renderApprovalCardsFromCache();
}

function renderApprovalCardsFromCache() {
  const listEl = $('approval-list');
  const countEl = $('approval-count-label');
  const filterValue = $('approval-recruiter-filter').value;
  const rows = filterValue
    ? _approvalAllRows.filter(r => (r.recruiter || '').trim() === filterValue)
    : _approvalAllRows;
  const positions = _approvalPositions;

  countEl.textContent = approvalCountText();
  if (rows.length === 0) {
    listEl.innerHTML = '<div class="empty">承認待ちの候補者はいません</div>';
    return;
  }

  listEl.innerHTML = rows.map(row => {
    const platformLabel = PLATFORM_LABELS[row.platform] || row.platform;
    const metaParts = [row.age, row.company, row.univ].filter(Boolean);
    const posOptions = positions.length > 0 ? positions : (row.position ? [row.position] : []);
    const optionsHtml = posOptions.map(p =>
      `<option value="${escapeHtml(p)}"${p === row.position ? ' selected' : ''}>${escapeHtml(p)}</option>`
    ).join('');
    // プルダウンは幅の都合で長いポジション名が省略されて見えなくなることがあるため、
    // 選択中のポジション名を上に全文表示する（プルダウンを変更すると更新される）
    //
    // 通常の<a target="_blank">はタブがアクティブになった瞬間にポップアップが自動的に
    // 閉じてしまい、承認待ちリストの続きを見失う原因になっていた。バックグラウンドタブ
    // として開く(chrome.tabs.create({active:false}))ことで、ポップアップを開いたまま
    // 確認できるようにする
    // content.js側に本人特定用の会社名・年齢・大学名を渡し、検討中リストページを開いた
    // 瞬間に自動でスクロール・ハイライトしてもらう（今までは人が一覧を目でスクロールして
    // 探す必要があり手間だった）。会社名が無ければ自動特定できないため付けない。
    const findParams = row.company ? JSON.stringify({ company: row.company, age: row.age || '', univ: row.univ || '' }) : '';
    const roomLinkHtml = row.room_url
      ? `<button type="button" class="approval-card-room-link" data-room-url="${escapeHtml(row.room_url)}" data-find="${escapeHtml(findParams)}">検討中リストを開く（自動で本人まで移動）</button>`
      : '';
    // AI判定時に取得済みのフルプロフィール(full_profile)がある場合、短いAI要約だけでは
    // 判断材料が足りないという課題への対応として、RDSに行かなくても中身を確認できるよう
    // クリックで展開できるようにする（古いデータにはこの列が無いので、無ければ非表示）
    const profileDetailHtml = row.full_profile
      ? `<details class="approval-card-profile-detail">
          <summary>詳細プロフィールを見る</summary>
          <div class="approval-card-profile-text">${escapeHtml(row.full_profile)}</div>
        </details>`
      : '';
    return `<div class="approval-card" data-id="${row.id}">
      <div class="approval-card-top">
        <span class="approval-card-platform">${escapeHtml(platformLabel)}</span>
        <span class="approval-card-meta">${escapeHtml(metaParts.join(' · ') || '情報なし')}</span>
      </div>
      ${row.ai_reason ? `<div class="approval-card-reason">AI：${escapeHtml(row.ai_reason)}</div>` : ''}
      ${profileDetailHtml}
      ${roomLinkHtml}
      <div class="approval-card-position-label">送信ポジション: ${escapeHtml(row.position || '（未設定）')}</div>
      <select class="approval-position-select">${optionsHtml || '<option value="">（ポジション一覧未取得）</option>'}</select>
      <div class="approval-card-actions">
        <button class="approve-btn" data-action="approve">承認</button>
        <button class="reject-btn" data-action="reject">却下</button>
      </div>
    </div>`;
  }).join('');

  listEl.querySelectorAll('.approval-card').forEach(card => {
    const id = card.dataset.id;
    const select = card.querySelector('.approval-position-select');
    const positionLabel = card.querySelector('.approval-card-position-label');
    select.addEventListener('change', () => {
      positionLabel.textContent = `送信ポジション: ${select.value || '（未設定）'}`;
    });
    const roomLinkBtn = card.querySelector('.approval-card-room-link');
    if (roomLinkBtn) {
      roomLinkBtn.addEventListener('click', async () => {
        const roomUrl = roomLinkBtn.dataset.roomUrl;
        const find = roomLinkBtn.dataset.find || '';
        const url = find ? `${roomUrl}#snowweFind=${encodeURIComponent(find)}` : roomUrl;
        await snowweOpenOrReuseFindTab(roomUrl, url, find);
      });
    }
    card.querySelector('[data-action="approve"]').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        await updateScoutQueueEntry(id, { status: 'approved', position: select.value, reviewed_at: new Date().toISOString() });
        card.remove();
        _approvalAllRows = _approvalAllRows.filter(r => String(r.id) !== String(id));
        countEl.textContent = approvalCountText();
      } catch (err) {
        btn.disabled = false;
        alert('承認処理に失敗しました: ' + (err.message || ''));
      }
    });
    card.querySelector('[data-action="reject"]').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        await updateScoutQueueEntry(id, { status: 'rejected', reviewed_at: new Date().toISOString() });
        card.remove();
        _approvalAllRows = _approvalAllRows.filter(r => String(r.id) !== String(id));
        countEl.textContent = approvalCountText();
      } catch (err) {
        btn.disabled = false;
        alert('却下処理に失敗しました: ' + (err.message || ''));
      }
    });
  });
}

// 承認待ちカード数の表示テキストを、フィルター適用状態に応じて組み立てる
// （renderApprovalCardsFromCache初期表示・承認/却下による1件減算のどちらでも使う）
function approvalCountText() {
  const filterValue = $('approval-recruiter-filter').value;
  const rows = filterValue
    ? _approvalAllRows.filter(r => (r.recruiter || '').trim() === filterValue)
    : _approvalAllRows;
  return filterValue
    ? `${rows.length}件が承認待ち（全${_approvalAllRows.length}件中、${filterValue}さんの分）`
    : `${rows.length}件が承認待ち`;
}

$('approval-refresh-btn').addEventListener('click', renderApprovalQueue);
$('approval-recruiter-filter').addEventListener('change', renderApprovalCardsFromCache);

// ============================================================
// ユーティリティ
// ============================================================
function setStatus(tab, type, message) {
  const idMap = { generate: 'status', suggest: 'suggest-status', screening: 'screening-status', chat: 'chat-status' };
  const el = $(idMap[tab] || 'status');
  if (!el) return;
  el.className = `status ${type}`;
  if (type === 'loading') {
    el.innerHTML = `<div class="spinner"></div>${message}`;
  } else {
    el.textContent = message;
  }
}

// ============================================================
// タブ6: 社内ナレッジへの相談（チャット）
// ============================================================
//
// ナレッジは scout 側のFAQ（/faq の画面で編集できるもの）を読む。
// ポジションマスタと同じAPI・同じ絞り込みで取る。このリポジトリは公開されて
// いるためSupabaseの公開鍵も公開されており、そこに社内の情報を置いて直接読む
// 形にすると誰でも読める。新しい置き場を作らないのは、同じことを2か所に書くと
// 必ず片方が古くなるため。
//
// ベクトル検索は使わない。ナレッジ全部をそのままプロンプトに入れる。
// 検索を挟むと「ナレッジには書いてあるのに答えられない」が起き、原因の
// 切り分けが要るようになる。量が増えて入りきらなくなってから考える。
// 繰り返し送る部分はプロンプトキャッシュで安くする。

const CHAT_MODEL = 'claude-opus-4-8';
// 1時間はキャッシュを使う。スプレッドシートを直した直後に反映したい場合は
// 「ナレッジを取り直す」で取り直せる
const KNOWLEDGE_TTL_MS = 60 * 60 * 1000;
// 会話が長くなるとナレッジごと毎回送ることになるため、直近の往復だけ残す
const CHAT_MAX_TURNS = 12;

let _chatMessages = [];
// 画面に開いている候補者。読み込んだときだけ会話に添える。
// 自動で毎回読まないのは、相談タブは候補者を開いていないときにも使うため
// （基準や操作の質問）。そこで勝手に別人のプロフィールが混ざると、答えが
// 静かにずれる。読み込んだことを画面に出して、消せるようにしておく
let _chatCandidate = null;

function chatAppend(role, text) {
  const log = $('chat-log');
  if (!log) return null;
  // 最初の説明文は、1通目が入った時点で消す
  if (_chatMessages.length <= 1 && log.firstElementChild && !log.dataset.started) {
    log.innerHTML = '';
    log.dataset.started = '1';
  }
  const wrap = document.createElement('div');
  wrap.className = `chat-msg ${role === 'user' ? 'user' : 'ai'}`;
  const who = document.createElement('div');
  who.className = 'chat-who';
  who.textContent = role === 'user' ? 'あなた' : 'アシスタント';
  const body = document.createElement('div');
  body.className = 'chat-body';
  // 本人の質問はそのまま、アシスタントの答えは太字・リンクを表示する
  if (role === 'user') body.textContent = text;
  else body.innerHTML = renderChatText(text);
  wrap.appendChild(who);
  wrap.appendChild(body);
  log.appendChild(wrap);
  log.scrollTop = log.scrollHeight;
  return body;
}

// ナレッジを取得する。失敗しても、前に取れていたものがあればそれを使う
// （取得できないからといって相談できなくなるより良い）
async function loadKnowledge(force = false) {
  const cached = await chrome.storage.local.get(['knowledgeCache']).catch(() => ({}));
  const c = cached.knowledgeCache;
  if (!force && c && Date.now() - (c.fetchedAt || 0) < KNOWLEDGE_TTL_MS) return c;

  let resp;
  try {
    resp = await chrome.runtime.sendMessage({ type: 'getKnowledge' });
  } catch (e) {
    if (c) return c;
    throw new Error(`ナレッジを取得できませんでした（${e.message}）`);
  }
  if (!resp || resp.error) {
    if (c) return c;
    throw new Error(resp?.error || 'ナレッジを取得できませんでした');
  }
  const fresh = { items: resp.items || [], fetchedAt: Date.now() };
  await chrome.storage.local.set({ knowledgeCache: fresh }).catch(() => {});
  return fresh;
}

function buildKnowledgeBlock(items, positions) {
  const lines = [];
  if (positions && positions.length) {
    lines.push('# 募集中のポジション一覧');
    lines.push(positions.join('\n'));
    lines.push('');
  }
  if (items && items.length) {
    lines.push('# 社内ナレッジ（scoutのFAQ）');
    for (const it of items) lines.push(`## ${it.title}\n${it.body}`);
  }
  return lines.join('\n');
}

// 相談は Slack のボット（Snow-we アシスタント）と同じ頭脳に聞く（background.js の botChat）。
// ボットは Scout・スカウトの数字・ポジション・共有ドライブ・Slack を調べて答える。
// 画面の候補者を読み込んでいれば、その経歴（と近いポジション）を添えて送る。費用はボットの予算から払う
// 見出しの基本情報を、経歴の前に1行で添える（例：【基本情報】39歳・男性・東京都・年収1,000〜1,250万円）
function basicsLine(b) {
  if (!b) return '';
  const parts = [b.age, b.gender, b.area, b.income ? `年収${b.income.replace(/^年収/, '')}` : ''].filter(Boolean);
  return parts.length ? `【基本情報】${parts.join('・')}\n\n` : '';
}

// 答えの文を表示用に整える：HTML として読まず（そのまま文字として出す）、*太字* と **太字** を太字に、URL を押せるリンクにする
function renderChatText(text) {
  const esc = String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return esc
    .replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s（(「・])\*([^*\n]+?)\*(?=$|[\s）)」、。・:：])/gm, '$1<strong>$2</strong>')
    .replace(/(https?:\/\/[^\s<>"）」、]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
}

async function runChat(preset) {
  const input = $('chat-input');
  const question = (preset || input.value || '').trim();
  if (!question) return;

  $('chat-send-btn').disabled = true;
  document.querySelectorAll('#chat-quick .chip-btn').forEach(b => { b.disabled = true; });
  if (!preset) input.value = '';
  _chatMessages.push({ role: 'user', content: question });
  chatAppend('user', question);
  setStatus('chat', 'loading', '調べています…（Scout や資料を見るので、数十秒かかることがあります）');

  try {
    await refreshChatCandidate().catch(() => null);
    const candidate = _chatCandidate ? {
      platform: _chatCandidate.platform || '',
      profileText: basicsLine(_chatCandidate.basics) + _chatCandidate.profileText.slice(0, 10000)
        + (_chatCandidate.matches && _chatCandidate.matches.length
          ? '\n\n（参考：この候補者と内容が近い募集中のポジション）\n'
            + _chatCandidate.matches.map((m, i) => `${i + 1}. ${m.firm}｜${m.title}`).join('\n')
          : ''),
    } : null;
    const res = await chrome.runtime.sendMessage({
      type: 'botChat', messages: _chatMessages.slice(-CHAT_MAX_TURNS), candidate,
    });
    if (!res || !res.ok) throw new Error((res && res.error) || 'ボットに届きませんでした');
    const answer = (res.text || '').trim() || '（応答が空でした）';
    _chatMessages.push({ role: 'assistant', content: answer });
    chatAppend('assistant', answer);
    setStatus('chat', 'success', _chatCandidate ? '回答しました（画面の候補者を前提に）' : '回答しました');
  } catch (e) {
    // 送って失敗した質問を履歴に残すと、次の送信で文脈が壊れる
    _chatMessages.pop();
    setStatus('chat', 'error', e.message);
  } finally {
    $('chat-send-btn').disabled = false;
    document.querySelectorAll('#chat-quick .chip-btn').forEach(b => { b.disabled = false; });
  }
}

if ($('chat-send-btn')) {
  $('chat-send-btn').addEventListener('click', () => runChat());
  $('chat-input').addEventListener('keydown', e => {
    // 日本語入力では、変換を確定するEnterもこのイベントに来る。確定のつもりで
    // 押したEnterで送信され、書きかけの文がそのまま飛ぶ。実機で「未経験かの
    // ポジションは」が送られ、続けて「？」まで入れた分が2通目として飛んだ。
    // 変換中(isComposing)は送信しない。keyCode 229 は古い環境向けの保険
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); runChat(); }
  });
  $('chat-reset-btn').addEventListener('click', () => {
    _chatMessages = [];
    renderChatCandidate();
    const log = $('chat-log');
    log.innerHTML = '<div class="msg-muted">会話をリセットしました。</div>';
    delete log.dataset.started;
    setStatus('chat', '', '');
  });
  document.querySelectorAll('#chat-quick .chip-btn').forEach(btn => {
    btn.addEventListener('click', () => runChat(btn.dataset.q));
  });
}


// 画面に開いている候補者を読み込んで、会話に添えられるようにする。
// プロフィールの取得は文生成タブと同じ経路（取り切れていない場合は弾く）。
// あわせて、その候補者に内容が近いポジションをベクトル検索で引いておく。
// ポジションは735件あり、名前の一覧だけでは「この人に合うのは」に答えられない
// タブのアドレスから媒体名（ボットに、どの媒体の候補者かを伝えるため）
function platformNameFromUrl(url) {
  const h = (() => { try { return new URL(url).hostname; } catch (_) { return ''; } })();
  const table = [[/bizreach|es-support/, 'ビズリーチ'], [/doda/, 'dodaX'], [/recruitdirect|rikunabi|hrtech/, 'RDS'],
    [/green-japan/, 'グリーン'], [/ambi/, 'AMBI'], [/mynavi/, 'マイナビ'], [/linkedin/, 'LinkedIn']];
  const hit = table.find(([re]) => re.test(h));
  return hit ? hit[1] : '';
}

// 画面に開いている候補者を、相談を送るたびに自動で読み取る（ボタンを押さなくてよい）。
// 同じ人なら前の結果を使い回し、別の人に変わったら読み直す。候補者の画面でなければ「候補者なし」で答える。
// 「外す」を押した人は、画面の候補者が変わるまで添えない
let _chatCandidateOff = null; // 外した候補者の経歴（同じ人のあいだは添えない）

async function refreshChatCandidate() {
  let tab, profileData;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    profileData = await getProfileSafe(tab);
  } catch (_) { profileData = null; }
  const profileText = profileData && profileData.success ? (profileData.profileText || '') : '';
  if (!profileText || !isLikelyProfileText(profileText).ok) {
    _chatCandidate = null;
    renderChatCandidate();
    return null;
  }
  if (_chatCandidateOff === profileText) { _chatCandidate = null; renderChatCandidate(); return null; }
  _chatCandidateOff = null;
  if (_chatCandidate && _chatCandidate.profileText === profileText) return _chatCandidate;

  let matches = [];
  try {
    const res = await chrome.runtime.sendMessage({ type: 'matchPositions', profileText: stripScoutHistory(profileText), limit: 12 });
    // 提案タブと同じく、在籍歴のあるファームの求人は出さない
    if (res?.ok && res.positions?.length) {
      matches = excludeFormerFirmPositions(res.positions, detectFormerFirms(profileText)).kept;
    } else if (res?.error) console.warn('[Snow-we] 相談タブ: 求人の検索に失敗:', res.error);
  } catch (e) {
    console.warn('[Snow-we] 相談タブ: 求人の検索に失敗:', e.message);
  }
  _chatCandidate = { profileText, matches, basics: profileData.basics || {}, platform: platformNameFromUrl(tab && tab.url), at: Date.now() };
  renderChatCandidate();
  return _chatCandidate;
}

function renderChatCandidate() {
  const el = $('chat-candidate-status');
  if (!el) return;
  el.innerHTML = '';
  const span = document.createElement('span');
  if (!_chatCandidate) {
    span.textContent = '画面に候補者が開かれていないので、候補者なしで答えます';
    el.appendChild(span);
    return;
  }
  span.textContent = `画面の候補者${_chatCandidate.platform ? `（${_chatCandidate.platform}）` : ''}を前提に答えます`;
  const clear = document.createElement('button');
  clear.textContent = '外す';
  clear.className = 'btn chat-clear-btn';
  // 候補者と関係ない質問のときに外せるように
  clear.addEventListener('click', () => { _chatCandidateOff = _chatCandidate && _chatCandidate.profileText; _chatCandidate = null; renderChatCandidate(); });
  el.appendChild(span);
  el.appendChild(clear);
}



document.querySelectorAll('.tab-btn[data-tab="chat"]').forEach(btn => {
  btn.addEventListener('click', () => { refreshChatCandidate().catch(() => {}); });
});

// ============================================================
// 画面診断（設定タブ）
// ============================================================
//
// 媒体が画面を変えるたびに「開発者ツールでこの1行を実行してください」を繰り返して
// いた。ビズリーチとLinkedInで何度も往復した。記録に使うのと同じ処理をその場で
// 走らせて結果を見せれば、誰でも、どの媒体のどの画面でも確認できる。
// 画面の表示と違う項目があれば、それが直すべき場所だと一目で分かる。
async function runDiagnose() {
  const pre = $('diagnose-result');
  const copyBtn = $('diagnose-copy-btn');
  pre.style.display = 'block';
  pre.textContent = '診断中...';
  copyBtn.style.display = 'none';
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    let res;
    try {
      res = await chrome.tabs.sendMessage(tab.id, { action: 'diagnosePage' });
    } catch (_) {
      // content.jsが動いていない。更新後にページを再読み込みしていない場合がこれ
      pre.textContent = 'この画面では拡張機能が動いていません。\nページを再読み込み（F5）してから、もう一度押してください。';
      return;
    }
    if (!res || !res.ok) {
      pre.textContent = `診断できませんでした: ${res?.error || '応答がありません'}`;
      return;
    }
    const r = res.result;
    const line = (k, v) => `${k.padEnd(12, '　')} ${v}`;
    const pend = r.pending ? [
      `▼ 実際に記録される内容（スカウト開始を押した時点の控え / ${r.pending.agoSec}秒前）`,
      line('  候補者ID', r.pending.candidateId),
      line('  会社名', r.pending.company),
      line('  大学', r.pending.univ),
      line('  年齢', r.pending.age),
      ...(r.pendingCompanyWhere ? [line('  会社名の出所', r.pendingCompanyWhere)] : []),
      line('  ポジション', r.positionToRecord || r.pending.fallbackPosition || '(なし)'),
      ...(r.positionSource ? [line('  ポジションの出所', r.positionSource)] : []),
      line('  件名', r.pending.subject || r.subject || '(取れません)'),
      line('  特徴量', r.pending.features || '(なし)'),
      '',
    ] : (r.pendingExpected === false ? [
      '▼ 控えはありません（この媒体では正常です）',
      '  候補者ごとのスカウト開始ボタンが無いため、送信時に画面から組み立てます。',
      '  下の「読み直し」の内容がそのまま記録されます。',
      '',
    ] : [
      '▼ 控えがありません',
      '  スカウト開始のボタン（封筒／スカウトを作成 等）をまだ押していないか、',
      '  押しても候補者を特定できていません。押した直後にもう一度診断してください。',
      '',
    ]);
    // 一番上に結論を出す。「読めるか」ではなく「送ったら記録されるか」が知りたいこと
    const verdict = r.verdict === 'ok' ? [
      '━━━━━━━━━━━━━━━━━━━━━━━━',
      '○ この画面で送れば記録されます',
      `   ${r.verdictReason}`,
      ...(r.willRecordId ? [
        `   記録される候補者 ${r.willRecordId}`,
        `   会社名 ${r.willRecordCompany || '(取れません)'} / 大学 ${r.willRecordUniv || '(取れません)'}`
        + ` / 年齢 ${r.willRecordAge || '(取れません)'}`,
      ] : []),
      '━━━━━━━━━━━━━━━━━━━━━━━━',
      '',
    ] : r.verdict === 'wait' ? [
      '━━━━━━━━━━━━━━━━━━━━━━━━',
      '－ まだ判定できません（失敗ではありません）',
      `   ${r.verdictReason}`,
      '━━━━━━━━━━━━━━━━━━━━━━━━',
      '',
    ] : r.verdict === 'ng' ? [
      '━━━━━━━━━━━━━━━━━━━━━━━━',
      '× この画面で送っても記録されません',
      `   ${r.verdictReason}`,
      '━━━━━━━━━━━━━━━━━━━━━━━━',
      '',
    ] : [];
    const text = [
      ...verdict,
      line('媒体', `${r.platform}（v${r.version}）`),
      line('URL', r.url),
      line('通信の検知', r.netHook ? 'あり' : 'なし ← F5してください'),
      line('送信API', r.sendRequestRegistered ? '登録済み（確実に検知できます）'
        : (r.bulkRequestRegistered ? '一括送信のみ登録済み' : '未登録（ボタンで検知します）')),
      '',
      ...pend,
      '▼ いま画面から読み直した場合（参考。別の候補者を拾っていることがあります）',
      line('読み取り元', r.source),
      line('候補者ID', r.candidateId || '-'),
      line('会社名', r.company || '-'),
      ...(r.companyWhere ? [line('会社名の出所', r.companyWhere)] : []),
      line('大学', r.univ || '-'),
      ...(r.univWhere ? [line('大学の出所', r.univWhere)] : []),
      line('年齢', r.age || '-'),
      ...(r.ageWhere ? [line('年齢の出所', r.ageWhere)] : []),
      line('テンプレート', r.template || '-'),
      line('件名', r.subject || '(取れません)'),
      line('特徴量', r.features || '-'),
      line('本文', r.bodyLength ? `${r.bodyLength}文字` : '(取れません)'),
      '',
      ...(r.bulkSelected ? ['', `一括送信で記録される候補者: ${r.bulkSelected}人（いまチェックが入っている人）`,
        ...(r.bulkSamples || []).map(b => `  ${b.id} / 会社 ${b.company || '(取れません)'}`
          + ` / 大学 ${b.univ || '(取れません)'} / 年齢 ${b.age || '(取れません)'}`),
        ...(r.bulkSelected > 3 ? [`  …ほか ${r.bulkSelected - 3}人`] : [])] : []),
      ...(r.lines && r.lines.length ? ['', '読み取り元の中身（先頭20行）',
        ...r.lines.map((l, i) => `  ${String(i + 1).padStart(2)}行 ${l.slice(0, 60)}`)] : []),
      '',
      '画面にあるボタン（○＝認識対象／×＝対象外）',
      ...(r.detectBy ? [`  送信の検知方法: ${r.detectBy}`] : []),
      ...(r.buttons || []).map(b => '  ' + b),
      r.error ? `\nエラー: ${r.error}` : '',
    ].join('\n');
    pre.textContent = text;
    copyBtn.style.display = 'inline-block';
    copyBtn.onclick = () => {
      navigator.clipboard.writeText(text).then(() => {
        copyBtn.textContent = 'コピーしました';
        setTimeout(() => { copyBtn.textContent = '結果をコピー'; }, 2000);
      }).catch(() => {});
    };
  } catch (e) {
    pre.textContent = `診断できませんでした: ${e.message}`;
  }
}

if ($('diagnose-btn')) $('diagnose-btn').addEventListener('click', () => runDiagnose());


// ============================================================
// 新機能のお知らせ・使い方（whats-new.js・guide.js）
// ============================================================
//
// 更新は自動で届くので、使う人は「何が変わったか」に気づけない。新しい版が届いたら上に1行出し、
// 「詳しく」で何ができるようになったか・使い方を見せる。「あとで」は今回だけ閉じ、「もう表示しない」は二度と出さない。
// 使い方は右上の「?」から、タブごとに見られる

function versionNum(v) {
  return String(v || '0').split('.').map(n => parseInt(n, 10) || 0).reduce((a, n) => a * 1000 + n, 0);
}

// この版までに入ったお知らせ（新しい順）
function availableNews() {
  if (typeof WHATS_NEW === 'undefined') return [];
  const cur = versionNum(chrome.runtime.getManifest().version);
  return WHATS_NEW.filter(n => versionNum(n.version) <= cur);
}

let _newsLaterThisTime = false;

async function renderNewsBar() {
  const bar = $('news-bar');
  if (!bar) return;
  const { whatsNewDismissed = [] } = await chrome.storage.local.get(['whatsNewDismissed']).catch(() => ({}));
  const next = availableNews().find(n => !whatsNewDismissed.includes(n.id));
  if (!next || _newsLaterThisTime) { bar.hidden = true; return; }
  $('news-title').textContent = next.title;
  bar.dataset.id = next.id;
  bar.hidden = false;
}

async function dismissNews(id) {
  const { whatsNewDismissed = [] } = await chrome.storage.local.get(['whatsNewDismissed']).catch(() => ({}));
  if (!whatsNewDismissed.includes(id)) whatsNewDismissed.push(id);
  await chrome.storage.local.set({ whatsNewDismissed });
}

// シート：開く・中身を入れる・閉じる。戻る先を1つだけ覚える
let _sheetBack = null;
function openSheet(title, build, back = null) {
  const sheet = $('sheet');
  $('sheet-title').textContent = title;
  const body = $('sheet-body');
  body.innerHTML = '';
  build(body);
  body.scrollTop = 0;
  _sheetBack = back;
  $('sheet-back').hidden = !back;
  sheet.hidden = false;
  $('sheet-close').focus();
}
function closeSheet() { $('sheet').hidden = true; _sheetBack = null; }

function mkEl(tag, text, cls) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}
function list(tag, items) {
  const ul = document.createElement(tag);
  (items || []).forEach(t => ul.appendChild(mkEl('li', t)));
  return ul;
}

function goTab(tab) {
  closeSheet();
  document.querySelector(`.tab-btn[data-tab="${tab}"]`)?.click();
}

function showNewsDetail(news, back = null) {
  openSheet('新機能のお知らせ', body => {
    body.appendChild(mkEl('div', `v${news.version}・${news.date}`, 'sheet-meta'));
    body.appendChild(mkEl('h3', news.title));
    body.appendChild(mkEl('p', news.summary));
    if (news.points?.length) { body.appendChild(mkEl('h3', 'できるようになったこと')); body.appendChild(list('ul', news.points)); }
    if (news.steps?.length) { body.appendChild(mkEl('h3', '使い方')); body.appendChild(list('ol', news.steps)); }
    const actions = mkEl('div', null, 'sheet-actions');
    if (news.tab) {
      const go = mkEl('button', '使ってみる', 'primary-btn');
      go.type = 'button';
      go.addEventListener('click', () => goTab(news.tab));
      actions.appendChild(go);
    }
    if (news.guide) {
      const g = mkEl('button', '使い方をくわしく見る', 'btn btn-block');
      g.type = 'button';
      g.addEventListener('click', () => showGuide(news.guide, () => showNewsDetail(news, back)));
      actions.appendChild(g);
    }
    body.appendChild(actions);
  }, back);
}

function showGuideIndex() {
  openSheet('使い方', body => {
    const idx = mkEl('div', null, 'guide-index');
    (typeof GUIDE !== 'undefined' ? GUIDE : []).forEach(g => {
      const b = document.createElement('button');
      b.type = 'button';
      b.appendChild(mkEl('span', g.title));
      b.appendChild(mkEl('span', '›', 'chev'));
      b.addEventListener('click', () => showGuide(g.id, showGuideIndex));
      idx.appendChild(b);
    });
    body.appendChild(idx);
    const news = availableNews();
    if (news.length) {
      body.appendChild(mkEl('h3', 'これまでのお知らせ'));
      news.forEach(n => {
        const item = mkEl('div', null, 'news-list-item');
        const b = mkEl('button', n.title, 'text-btn');
        b.type = 'button';
        b.addEventListener('click', () => showNewsDetail(n, showGuideIndex));
        item.appendChild(b);
        item.appendChild(mkEl('div', `v${n.version}・${n.date}`, 'sheet-meta'));
        body.appendChild(item);
      });
    }
  });
}

function showGuide(id, back = showGuideIndex) {
  const g = (typeof GUIDE !== 'undefined' ? GUIDE : []).find(x => x.id === id);
  if (!g) return showGuideIndex();
  openSheet(`使い方：${g.title}`, body => {
    body.appendChild(mkEl('h3', 'できること'));
    body.appendChild(list('ul', g.what));
    body.appendChild(mkEl('h3', '使い方'));
    body.appendChild(list('ol', g.steps));
    if (g.trouble?.length) { body.appendChild(mkEl('h3', 'うまくいかないとき')); body.appendChild(list('ul', g.trouble)); }
    const tabs = ['generate', 'suggest', 'screening', 'chat', 'settings'];
    if (tabs.includes(g.id)) {
      const actions = mkEl('div', null, 'sheet-actions');
      const go = mkEl('button', `「${g.title}」タブを開く`, 'btn btn-block');
      go.type = 'button';
      go.addEventListener('click', () => goTab(g.id));
      actions.appendChild(go);
      body.appendChild(actions);
    }
  }, back);
}

document.addEventListener('DOMContentLoaded', () => {
  if (!$('news-bar')) return;
  renderNewsBar().catch(() => {});
  const current = () => WHATS_NEW.find(n => n.id === $('news-bar').dataset.id);
  $('news-open').addEventListener('click', () => { const n = current(); if (n) showNewsDetail(n); });
  $('news-later').addEventListener('click', () => { _newsLaterThisTime = true; renderNewsBar(); });
  $('news-dismiss').addEventListener('click', async () => { await dismissNews($('news-bar').dataset.id); renderNewsBar(); });
  $('guide-btn').addEventListener('click', () => showGuideIndex());
  $('sheet-close').addEventListener('click', closeSheet);
  $('sheet-back').addEventListener('click', () => { if (_sheetBack) _sheetBack(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('sheet').hidden) closeSheet(); });
});


// ============================================================
// 自動更新が動いているか（autoupdate-status.json）
// ============================================================
//
// 自動更新は PC 側の仕組みなので、入れたのに動いていなくても誰も気づけなかった（12/6、Windows で丸1日止まっていた）。
// 自動更新は動くたびに拡張機能のフォルダへ時刻を書き残すので、それを読んで設定タブに出し、
// 入っていない・2時間以上動いていないときはパネルの上に知らせる
const AUTOUPDATE_STALE_HOURS = 2;

function agoText(ms) {
  const m = Math.round(ms / 60000);
  if (m < 1) return 'たった今';
  if (m < 60) return `${m}分前`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}時間前`;
  return `${Math.floor(h / 24)}日前`;
}

async function renderAutoUpdateStatus() {
  const res = await chrome.runtime.sendMessage({ type: 'getAutoUpdateStatus' }).catch(() => null);
  const st = res && res.status;
  const line = $('autoupdate-status'), bar = $('autoupdate-bar'), barText = $('autoupdate-bar-text');
  let problem = '';
  if (!st) {
    problem = '自動更新が入っていないようです。このままだと新しい版が届かず、スカウトが記録されなくなることがあります。';
    if (line) { line.textContent = '入っていません（まだ1回も動いていません）'; line.className = 'hint msg-ng'; }
  } else {
    const age = Date.now() - Date.parse(st.at);
    const stale = age > AUTOUPDATE_STALE_HOURS * 3600000;
    if (st.result !== 'ok') problem = `自動更新がうまく動いていません（${st.message || st.result}）。`;
    else if (stale) problem = `自動更新が${agoText(age)}から動いていません。PC をスリープから戻した直後なら、しばらく待つと動きます。`;
    if (line) {
      line.textContent = problem ? `止まっています（最後に動いたのは${agoText(age)}）` : `動いています（最後の確認 ${agoText(age)}）`;
      line.className = problem ? 'hint msg-ng' : 'hint msg-ok';
    }
  }
  if (bar) {
    bar.hidden = !problem;
    if (problem && barText) barText.textContent = problem;
  }
}

document.addEventListener('DOMContentLoaded', () => { renderAutoUpdateStatus().catch(() => {}); });
