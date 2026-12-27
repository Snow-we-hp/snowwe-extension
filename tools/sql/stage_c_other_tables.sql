-- 段階C：承認待ちリスト以外の表も、公開の鍵（anon）で読み書きできる所を閉じる（報告書の早4）。
-- Supabase の SQL Editor で実行する。ここは控え（自動では入らない）。
-- 「C-1」は今すぐ実行してよい。「C-2」は、全員が 1.105.2 以降にして、会社の Google でログインしてから実行する。

-- ── C-1（今すぐ実行してよい）──────────────────────────────────────────
begin;

-- 1. 使っていない表を、だれでも読み書きできる状態から外す
--    suggestion_logs：0件。どのシステムも使っていない（候補者の ID と提案したポジションを入れる表だった）
--    sync_health：2026-09 から書かれていない。どのシステムも使っていない
drop policy if exists "insert" on public.suggestion_logs;
drop policy if exists "read" on public.suggestion_logs;
drop policy if exists "sync_health_insert_anon" on public.sync_health;
drop policy if exists "sync_health_select_anon" on public.sync_health;

-- 2. ログインした人の決まりに「Google でログインした人」を足す。
--    いまは「メールアドレスが @snow-we.jp」しか見ていないので、Google 以外のログイン（メールとパスワード）で
--    @snow-we.jp を名乗っても通る。拡張機能は Google でしかログインしないので、だれも困らない
alter policy "snowwe_users_select_scout_queue" on public.scout_queue
  using (lower(auth.jwt() ->> 'email') like '%@snow-we.jp' and (auth.jwt() -> 'app_metadata' ->> 'provider') = 'google');
alter policy "snowwe_users_insert_scout_queue" on public.scout_queue
  with check (lower(auth.jwt() ->> 'email') like '%@snow-we.jp' and (auth.jwt() -> 'app_metadata' ->> 'provider') = 'google');
alter policy "snowwe_users_update_scout_queue" on public.scout_queue
  using (lower(auth.jwt() ->> 'email') like '%@snow-we.jp' and (auth.jwt() -> 'app_metadata' ->> 'provider') = 'google')
  with check (lower(auth.jwt() ->> 'email') like '%@snow-we.jp' and (auth.jwt() -> 'app_metadata' ->> 'provider') = 'google');
alter policy "snowwe_users_insert_scouts" on public.scouts
  with check (lower(auth.jwt() ->> 'email') like '%@snow-we.jp' and (auth.jwt() -> 'app_metadata' ->> 'provider') = 'google' and replied_at is null);

-- 3. 送信の取りこぼしと AI の判定の直しを、ログインした人の鍵でも書けるようにする（1.105.2 からその鍵で送る）
drop policy if exists "snowwe_users_insert_record_failures" on public.scout_record_failures;
create policy "snowwe_users_insert_record_failures" on public.scout_record_failures for insert to authenticated
  with check (lower(auth.jwt() ->> 'email') like '%@snow-we.jp' and (auth.jwt() -> 'app_metadata' ->> 'provider') = 'google');
drop policy if exists "snowwe_users_insert_ai_feedback" on public.ai_feedback;
create policy "snowwe_users_insert_ai_feedback" on public.ai_feedback for insert to authenticated
  with check (lower(auth.jwt() ->> 'email') like '%@snow-we.jp' and (auth.jwt() -> 'app_metadata' ->> 'provider') = 'google');

-- 4. 表に書いたときに自動で動く処理（トリガー）2つを、外から呼べないようにする
--    （トリガーとしての動きは変わらない）
revoke execute on function public.position_name_map_apply() from public, anon, authenticated;
revoke execute on function public.scouts_fill_scout_position() from public, anon, authenticated;

commit;

-- ── C-2（全員が 1.105.2 以降で、会社の Google でログインしてから）──────────────
-- 送信の記録・送信の取りこぼし・AI の判定の直しを、公開の鍵で書けないようにする。
-- ログインしていない人の送信の記録は、その人の Chrome に取っておかれ、ログインしたときにまとめて送られる。
-- 取りこぼしと判定の直しは取っておかれない（ログインするまで残らない）。
-- begin;
-- drop policy if exists "ext_insert_scouts" on public.scouts;
-- drop policy if exists "anon can insert failures" on public.scout_record_failures;
-- drop policy if exists "ext_insert_ai_feedback" on public.ai_feedback;
-- commit;

-- ── 確かめる（読むだけ）：公開の鍵で書ける・読める決まりの一覧 ──
-- C-1 のあとは、extension_heartbeats（拡張機能の様子。ログインしていない人を見つけるのに使う）・
-- positions（ポジションの名前と募集要件。候補者の情報は無い）・scouts・scout_record_failures・ai_feedback が残る。
-- C-2 のあとは、extension_heartbeats と positions だけが残る。
select tablename, policyname, cmd, roles from pg_policies
where schemaname = 'public' and (roles && array['anon', 'public']::name[])
order by tablename, policyname;

-- ── そのほか（画面で行う）──
-- ・使っていない控えの表 scouts_dedup_backup_20261114（251件）と scouts_removed_backup（1件）は、
--   公開の鍵では読めない。要らなければ Table Editor で消してよい（消すと戻せない）
-- ・Authentication → Sign In / Providers で、Google 以外のログイン（Email など）を使っていなければ切る

-- ── 戻す（困ったときだけ）──
-- create policy "insert" on public.suggestion_logs for insert to public with check (true);
-- create policy "read" on public.suggestion_logs for select to public using (true);
-- create policy "sync_health_insert_anon" on public.sync_health for insert to public with check (true);
-- create policy "sync_health_select_anon" on public.sync_health for select to public using (true);
-- alter policy "snowwe_users_select_scout_queue" on public.scout_queue using (lower(auth.jwt() ->> 'email') like '%@snow-we.jp');
-- alter policy "snowwe_users_insert_scout_queue" on public.scout_queue with check (lower(auth.jwt() ->> 'email') like '%@snow-we.jp');
-- alter policy "snowwe_users_update_scout_queue" on public.scout_queue using (lower(auth.jwt() ->> 'email') like '%@snow-we.jp') with check (lower(auth.jwt() ->> 'email') like '%@snow-we.jp');
-- alter policy "snowwe_users_insert_scouts" on public.scouts with check (lower(auth.jwt() ->> 'email') like '%@snow-we.jp' and replied_at is null);
-- grant execute on function public.position_name_map_apply() to public;
-- grant execute on function public.scouts_fill_scout_position() to public;
