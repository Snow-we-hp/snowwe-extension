// 会社の共有設定をログイン時に入れる処理（shared-config.js）のテスト。
// 実行: node tools/test_shared_config.mjs
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { sharedConfigFromRows, sharedConfigUpdates } = require('../shared-config.js');

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.log(`FAIL ${name}\n     ${e.message}`); process.exitCode = 1; }
}

const SHARED = { claude_api_key: 'KEY1', gas_url: 'https://gas/1', gas_secret: 'S1' };

test('行から設定を作る。空の値・知らない key は捨てる', () => {
  assert.deepEqual(
    sharedConfigFromRows([{ key: 'claude_api_key', value: ' KEY1 ' }, { key: 'gas_url', value: '' }, { key: 'other', value: 'x' }]),
    { claude_api_key: 'KEY1' });
  assert.deepEqual(sharedConfigFromRows(null), {});
});

test('新しく入った人（何も入っていない）には全部入れる', () => {
  const u = sharedConfigUpdates(SHARED, {});
  assert.equal(u.apiKey, 'KEY1');
  assert.deepEqual(u.gasSettings, { url: 'https://gas/1', secret: 'S1' });
  assert.deepEqual(u.sharedConfigApplied, SHARED);
});

test('担当者名など、ほかの設定は消さない', () => {
  const u = sharedConfigUpdates(SHARED, { gasSettings: { recruiter: 'ここな' } });
  assert.deepEqual(u.gasSettings, { recruiter: 'ここな', url: 'https://gas/1', secret: 'S1' });
});

test('自分で入れた値は上書きしない', () => {
  const u = sharedConfigUpdates(SHARED, { apiKey: 'MINE', gasSettings: { url: 'https://mine', secret: 'MS' } });
  assert.equal(u, null);
});

test('会社の値が変わったら、この仕組みで入れた人の値も新しくなる', () => {
  const stored = { apiKey: 'KEY1', gasSettings: { url: 'https://gas/1', secret: 'S1' }, sharedConfigApplied: SHARED };
  const u = sharedConfigUpdates({ ...SHARED, claude_api_key: 'KEY2' }, stored);
  assert.equal(u.apiKey, 'KEY2');
  assert.equal(u.gasSettings, undefined);
  assert.equal(u.sharedConfigApplied.claude_api_key, 'KEY2');
});

test('同じ値なら何もしない（毎回書き込まない）', () => {
  const stored = { apiKey: 'KEY1', gasSettings: { url: 'https://gas/1', secret: 'S1' }, sharedConfigApplied: SHARED };
  assert.equal(sharedConfigUpdates(SHARED, stored), null);
});

test('前から同じ値を手で入れていた人は、以後この仕組みで更新される', () => {
  const u = sharedConfigUpdates(SHARED, { apiKey: 'KEY1', gasSettings: { url: 'https://gas/1', secret: 'S1' } });
  assert.deepEqual(u, { sharedConfigApplied: SHARED });
});

test('会社の設定が空なら何もしない', () => {
  assert.equal(sharedConfigUpdates({}, {}), null);
});

test('background.js が shared-config.js を読み込み、ログイン・連絡・パネルを開いたときに入れる', () => {
  const bg = readFileSync(new URL('../background.js', import.meta.url), 'utf8');
  assert.ok(bg.includes("importScripts('shared-config.js')"));
  assert.ok((bg.match(/syncSharedConfig\(\)/g) || []).length >= 3);
  // 値をログに出さない
  assert.ok(!/console\.log\([^)]*updates\.apiKey/.test(bg));
});

console.log(`\n${passed} 件 OK`);
