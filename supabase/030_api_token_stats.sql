-- Ommaviy API (/v1/check): token bo'yicha kunlik statistika va oxirgi so'rovlar.
--
-- Worker so'rovlarni RAM'da yig'adi va ~30 s'da bir marta api_token_stats_add
-- orqali qo'shadi — har so'rovda Supabase'ga yozilmaydi. Admin panel (API
-- bo'limi) shu jadvaldan so'rovlar soni, o'rtacha/eng uzun javob vaqti va
-- xatolar sonini ko'rsatadi; recent_requests — oxirgi 30 ta so'rov.
--
-- api_token_hit (026) o'rnini bosadi: usage_count va last_used_at ham shu
-- yerda yangilanadi. Mavjud ma'lumotga tegmaydi. Qayta ishga tushirish xavfsiz.

begin;

create table if not exists public.api_token_daily (
  token_id bigint not null references public.api_tokens (id) on delete cascade,
  day date not null,
  requests integer not null default 0,
  ok integer not null default 0,
  not_found integer not null default 0,
  rate_limited integer not null default 0,
  errors integer not null default 0,
  latency_sum_ms bigint not null default 0,
  latency_count integer not null default 0,
  latency_max_ms integer not null default 0,
  primary key (token_id, day)
);

create index if not exists api_token_daily_day_idx on public.api_token_daily (day);

alter table public.api_token_daily enable row level security;
revoke all on public.api_token_daily from anon, authenticated;
grant select, insert, update, delete on public.api_token_daily to service_role;

alter table public.api_tokens add column if not exists recent_requests jsonb not null default '[]'::jsonb;

create or replace function public.api_token_stats_add(
  p_id bigint,
  p_day date,
  p_hits integer,
  p_requests integer,
  p_ok integer,
  p_not_found integer,
  p_rate_limited integer,
  p_errors integer,
  p_latency_sum bigint,
  p_latency_count integer,
  p_latency_max integer,
  p_recent jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.api_token_daily as d
    (token_id, day, requests, ok, not_found, rate_limited, errors, latency_sum_ms, latency_count, latency_max_ms)
  values
    (p_id, p_day, greatest(p_requests, 0), greatest(p_ok, 0), greatest(p_not_found, 0), greatest(p_rate_limited, 0),
     greatest(p_errors, 0), greatest(p_latency_sum, 0), greatest(p_latency_count, 0), greatest(p_latency_max, 0))
  on conflict (token_id, day) do update set
    requests = d.requests + excluded.requests,
    ok = d.ok + excluded.ok,
    not_found = d.not_found + excluded.not_found,
    rate_limited = d.rate_limited + excluded.rate_limited,
    errors = d.errors + excluded.errors,
    latency_sum_ms = d.latency_sum_ms + excluded.latency_sum_ms,
    latency_count = d.latency_count + excluded.latency_count,
    latency_max_ms = greatest(d.latency_max_ms, excluded.latency_max_ms);

  update public.api_tokens t
     set usage_count = t.usage_count + greatest(p_hits, 0),
         last_used_at = now(),
         recent_requests = (
           select coalesce(jsonb_agg(e order by e->>'t' desc), '[]'::jsonb)
             from (
               select e
                 from jsonb_array_elements(coalesce(p_recent, '[]'::jsonb) || coalesce(t.recent_requests, '[]'::jsonb)) as x(e)
                order by e->>'t' desc
                limit 30
             ) s
         )
   where t.id = p_id;
end;
$$;

revoke all on function public.api_token_stats_add(bigint, date, integer, integer, integer, integer, integer, integer, bigint, integer, integer, jsonb) from public, anon, authenticated;
grant execute on function public.api_token_stats_add(bigint, date, integer, integer, integer, integer, integer, integer, bigint, integer, integer, jsonb) to service_role;

commit;
