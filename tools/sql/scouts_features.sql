-- 送信の記録（scouts）に、候補者の特徴量と件名を足す（拡張機能 1.104.0〜。profile-features.js）。
-- Supabase の SQL Editor で、上の「列を足す」を1回だけ実行する。ここは控え（自動では入らない）。
--
-- 実行する順番はどちらが先でもよい。列が無いあいだに新しい版が送った記録は、拡張機能が
-- 特徴量を外して送り直すので、送信の記録そのものは消えない（その間の特徴量は残らない）。

-- ── 列を足す ──
alter table public.scouts add column if not exists features jsonb;
alter table public.scouts add column if not exists features_version text;

comment on column public.scouts.features is
  '送信時の候補者の特徴の区分と件名（拡張機能 profile-features.js）。文章そのもの・性別は入れない。読めなかった項目は missing に入る';
comment on column public.scouts.features_version is
  '特徴量の読み方の版（profile-features.js の PROFILE_FEATURES_VERSION）';

-- 拡張機能は公開の鍵（anon）とログインした人の鍵（authenticated）で scouts に書き込む。
-- 表全体に insert を許しているなら下は要らない。列ごとに許しているなら、新しい列にも許す
-- grant insert (features, features_version) on public.scouts to anon, authenticated;

-- ── 確かめる（読むだけ） ──
-- 媒体ごとに、特徴量が付いた割合と、よく読めていない項目
-- select platform,
--        count(*)                                   as sends,
--        count(features)                            as with_features,
--        count(*) filter (where features ? 'subject') as with_subject
-- from public.scouts where sent_at >= now() - interval '3 days' group by platform;
--
-- select platform, m as missing_item, count(*)
-- from public.scouts, jsonb_array_elements_text(features -> 'missing') as m
-- where sent_at >= now() - interval '3 days'
-- group by platform, m order by platform, count(*) desc;
