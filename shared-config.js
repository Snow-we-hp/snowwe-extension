// 会社の共有設定（Claude APIキー・スプレッドシート連携の URL とシークレット）を、ログインした人の Chrome に入れる。
// 設定は Supabase の extension_shared_config にあり、会社の Google アカウント（@snow-we.jp）でログインした人だけが読める。
// 新しく入った人が、ログインするだけで設定まで終わるようにするため。
// background.js（importScripts）と tools/test_shared_config.mjs から読み込む。
//
// 決まり:
// - 自分で入れた値は上書きしない（空のとき、または前回この仕組みで入れた値のままのときだけ入れる）
// - 会社の値が変わったら（キーの入れ替えなど）、この仕組みで入れた人の値も新しくなる
// - 値そのものはログに出さない

const SHARED_CONFIG_KEYS = ['claude_api_key', 'gas_url', 'gas_secret'];

// Supabase の行（[{key, value}]）を { claude_api_key, gas_url, gas_secret } に。空の値・知らない key は捨てる
function sharedConfigFromRows(rows) {
  const out = {};
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || !SHARED_CONFIG_KEYS.includes(r.key)) continue;
    const v = typeof r.value === 'string' ? r.value.trim() : '';
    if (v) out[r.key] = v;
  }
  return out;
}

// 保存している設定（apiKey・gasSettings・sharedConfigApplied）に対して、書き込む内容を返す。何も変えなくてよければ null
function sharedConfigUpdates(shared, stored) {
  const st = stored || {};
  const applied = { ...(st.sharedConfigApplied || {}) };
  const gas = { ...(st.gasSettings || {}) };
  const out = {};
  let gasChanged = false;
  // 今の値が空か、前回この仕組みで入れた値のままなら、会社の値にする
  const take = (current, key) => {
    const v = shared[key];
    if (!v) return undefined;
    const cur = typeof current === 'string' ? current.trim() : '';
    if (cur === v) { applied[key] = v; return undefined; }
    if (cur && cur !== applied[key]) return undefined; // 自分で入れた値
    applied[key] = v;
    return v;
  };

  const key = take(st.apiKey, 'claude_api_key');
  if (key !== undefined) out.apiKey = key;
  const url = take(gas.url, 'gas_url');
  if (url !== undefined) { gas.url = url; gasChanged = true; }
  const secret = take(gas.secret, 'gas_secret');
  if (secret !== undefined) { gas.secret = secret; gasChanged = true; }
  if (gasChanged) out.gasSettings = gas;

  const before = JSON.stringify(st.sharedConfigApplied || {});
  if (JSON.stringify(applied) !== before) out.sharedConfigApplied = applied;
  return Object.keys(out).length ? out : null;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { SHARED_CONFIG_KEYS, sharedConfigFromRows, sharedConfigUpdates };
}
