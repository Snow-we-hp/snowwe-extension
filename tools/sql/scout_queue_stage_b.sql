-- 段階B：承認待ちリスト（scout_queue）を、公開の鍵（anon）で読み書きできないようにする。
-- Supabase の SQL Editor で実行する。ここは控え（自動では入らない）。
--
-- 公開の鍵は拡張機能に書かれていて、だれでも読める。いまは公開の鍵だけで、承認待ち・承認済みの
-- 候補者の情報を読め、どの行の状態も書き換えられる（「承認済み」にすると自動スカウトが送ってしまう）。
-- 段階B のあとは、会社の Google アカウント（@snow-we.jp）でログインした拡張機能と、
-- 管理用の鍵（service_role）を持つ自動スカウトだけが読み書きできる。
--
-- ── 実行する前に（順番を守る）──
-- 1. 自動スカウト（RDS）を動かすパソコン全部で、claude/rpa-queue-lockdown の版にし、
--    .env に SUPABASE_SERVICE_ROLE_KEY を入れる（npm run agent を動かしているパソコンには、もう入っている）。
--    入れないまま実行すると、そのパソコンの npm run send は承認済みの人を読めず、何も送らない。
-- 2. 下の「確かめる」で、ログインしていない拡張機能が無いことを見る（あれば、その人にログインしてもらう）。
--    ログインしていない拡張機能は、記録を端末に取っておき、ログインしたときにまとめて送る（消えない）。

-- ── 確かめる（読むだけ）：直近14日に動いた拡張機能が、ログインしているか ──
with latest as (
  select distinct on (install_id) install_id, reported_at, ext_version,
         (auth_email is not null and auth_email <> '') as logged_in
  from public.extension_heartbeats
  where reported_at > now() - interval '14 days'
  order by install_id, reported_at desc
)
select logged_in, count(*) as installs, min(ext_version) as oldest, max(ext_version) as newest
from latest group by logged_in;

-- ── 段階B（ここから下を実行する）──
begin;
drop policy if exists "anon insert" on public.scout_queue;
drop policy if exists "anon update" on public.scout_queue;
drop policy if exists "scout_queue_select_working_set" on public.scout_queue;
commit;

-- ── 確かめる（読むだけ）：anon の決まりが残っていないこと（0行なら成功）──
select policyname, cmd, roles from pg_policies
where schemaname = 'public' and tablename = 'scout_queue' and 'anon' = any(roles);

-- ── 戻す（困ったときだけ）：段階B の前と同じ決まりに戻す ──
-- create policy "anon insert" on public.scout_queue for insert to anon with check (true);
-- create policy "anon update" on public.scout_queue for update to anon using (true) with check (true);
-- create policy "scout_queue_select_working_set" on public.scout_queue for select to anon
--   using (status = any (array['pending_review'::text, 'approved'::text]));
