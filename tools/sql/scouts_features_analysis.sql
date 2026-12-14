-- 送信の記録（scouts）に付けた特徴量・件名と、返信の関係を見る（読むだけ。Supabase の SQL Editor で1つずつ実行する）。
--
-- ■ 前提
--   ・特徴量と件名は拡張機能 1.104.0〜 が features 列に入れる（profile-features.js）。読み方を直した版は features_version で分かる
--     （1.104.1〜 が '2'。'1' のビズリーチは年収・最終ログインが読めていない）
--   ・返信は、毎時の同期が scouts.replied_at に書き戻す（scout-stats の gas/返信のクラウド書き戻し.gs）
--   ・送ってから14日以内の返信だけを「返信あり」と数え、送ってから14日たっていない送信は入れない
--     （返信の 9割強は14日以内。まだ返信が来るかもしれない送信を「返信なし」と数えると、新しい送信ほど低く見えるため）
--   ・追送（followup_count が2以上）は入れない（新規の送信だけを比べる）
--
-- ■ 読み方の注意
--   返信は月40件ほど。「返信率が1.5倍違う」を見分けるには、ビズリーチ（返信率約4%）で比べる両方に約1,800件ずつ要る。
--   件数（sends）が数百件のうちの差は、ほとんど偶然で説明がつく。下の ③ の「95%の幅」が重なっているうちは、差があるとは言えない。


-- ① 記録できているか：媒体ごとに、特徴量・件名が付いた割合と、よく読めていない項目（直近7日）
select platform,
       count(*)                                         as sends,
       count(features)                                  as with_features,
       count(*) filter (where features ? 'subject')     as with_subject,
       round(100.0 * count(features) / count(*), 1)     as features_pct
from public.scouts
where sent_at >= now() - interval '7 days'
group by platform
order by sends desc;

select platform, m as missing_item, count(*) as sends
from public.scouts, jsonb_array_elements_text(features -> 'missing') as m
where sent_at >= now() - interval '7 days'
group by platform, m
order by platform, sends desc;


-- ② 返信の書き戻しが効いているか：媒体・月ごとの送信数と、replied_at が入った数
select platform,
       to_char(sent_at at time zone 'Asia/Tokyo', 'YYYY-MM') as month,
       count(*)                                              as sends,
       count(replied_at)                                     as replied,
       round(100.0 * count(replied_at) / count(*), 2)        as reply_pct
from public.scouts
where sent_at >= '2026-05-01' and coalesce(followup_count, 1) <= 1
group by 1, 2
order by 1, 2;


-- ③ 特徴ごとの返信率（媒体ごと。送ってから14日たった新規の送信だけ）
with base as (
  select platform, features,
         (replied_at is not null and replied_at <= sent_at + interval '14 days') as replied
  from public.scouts
  where features is not null
    and features_version >= '2'
    and sent_at < now() - interval '14 days'
    and coalesce(followup_count, 1) <= 1
),
num as (
  select platform, replied, features,
         nullif(features ->> 'last_login_days', '')::int     as login_days,
         nullif(features ->> 'received_scouts', '')::int     as received,
         nullif(features ->> 'resume_updated_days', '')::int as resume_days
  from base
),
kv as (
  select platform, replied, x.feature, coalesce(x.value, '読めない') as value
  from num,
  lateral (values
    ('1 最終ログイン', case when login_days is null then null
                            when login_days = 0 then '0 当日'
                            when login_days <= 3 then '1 1〜3日前'
                            when login_days <= 7 then '2 4〜7日前'
                            when login_days <= 30 then '3 8〜30日前'
                            else '4 31日以上前' end),
    ('2 年収',               features ->> 'income_band'),
    ('3 在籍年数',           features ->> 'current_tenure'),
    ('4 希望との一致',       features ->> 'desire_match'),
    ('5 マネジメント',       case when features ->> 'management' is null then null
                                  else concat(features ->> 'management', ' ', features ->> 'management_size') end),
    ('6 英語',               features ->> 'english'),
    ('7 学歴',               features ->> 'education'),
    ('8 受け取ったスカウト', case when not features ? 'received_scouts' then '—（この媒体の画面に無い）'
                                  when received is null then null
                                  when received = 0 then '0 0通'
                                  when received <= 2 then '1 1〜2通'
                                  when received <= 9 then '2 3〜9通'
                                  else '3 10通以上' end),
    ('9 職務経歴書の更新',   case when not features ? 'resume_updated_days' then '—（この媒体の画面に無い）'
                                  when resume_days is null then null
                                  when resume_days <= 7 then '0 7日以内'
                                  when resume_days <= 30 then '1 8〜30日前'
                                  when resume_days <= 90 then '2 31〜90日前'
                                  else '3 91日以上前' end)
  ) as x(feature, value)
),
agg as (
  select platform, feature, value,
         count(*)                         as sends,
         count(*) filter (where replied)  as replies
  from kv
  group by platform, feature, value
)
-- 95%の幅は Wilson の方法（件数が少なくても 0% を下回らない）
select platform, feature, value, sends, replies,
       round(100.0 * replies / sends, 2) as reply_pct,
       round(100.0 * (p + z*z/(2*n) - z * sqrt(p*(1-p)/n + z*z/(4*n*n))) / (1 + z*z/n), 2) as low_pct,
       round(100.0 * (p + z*z/(2*n) + z * sqrt(p*(1-p)/n + z*z/(4*n*n))) / (1 + z*z/n), 2) as high_pct
from agg,
lateral (select replies::numeric / sends as p, sends::numeric as n, 1.96::numeric as z) as w
order by platform, feature, value;


-- ④ 希望の職種・業種ごとの返信率（1人に複数付くので、行の合計は送信数より多くなる）
with base as (
  select platform, features,
         (replied_at is not null and replied_at <= sent_at + interval '14 days') as replied
  from public.scouts
  where features is not null
    and features_version >= '2'
    and sent_at < now() - interval '14 days'
    and coalesce(followup_count, 1) <= 1
)
select platform, '希望職種' as feature, v as value,
       count(*) as sends, count(*) filter (where replied) as replies,
       round(100.0 * count(*) filter (where replied) / count(*), 2) as reply_pct
from base, jsonb_array_elements_text(coalesce(features -> 'desired_jobs', '[]'::jsonb)) as v
group by platform, v
union all
select platform, '希望業種', v,
       count(*), count(*) filter (where replied),
       round(100.0 * count(*) filter (where replied) / count(*), 2)
from base, jsonb_array_elements_text(coalesce(features -> 'desired_industries', '[]'::jsonb)) as v
group by platform, v
order by 1, 2, 4 desc;


-- ⑤ 件名ごとの返信率（宛名は伏せてある。送信数の多い順に30件）
with base as (
  select platform, features ->> 'subject' as subject,
         (replied_at is not null and replied_at <= sent_at + interval '14 days') as replied
  from public.scouts
  where features ? 'subject'
    and sent_at < now() - interval '14 days'
    and coalesce(followup_count, 1) <= 1
)
select platform, subject,
       count(*) as sends, count(*) filter (where replied) as replies,
       round(100.0 * count(*) filter (where replied) / count(*), 2) as reply_pct
from base
group by platform, subject
order by sends desc
limit 30;
