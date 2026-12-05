-- Admin «📊 Statistika»: funksiyalar kesimida jami (butun vaqt) foydalanishlar.
-- bot_usage_events (action, created_at) indeksi bor — group by action shu
-- indeks bo'yicha o'qiladi. Faqat service_role chaqiradi.
begin;

create or replace function public.get_feature_usage_totals()
returns jsonb
language sql
stable
set search_path = public
as $$
  select coalesce(jsonb_agg(x order by x.count desc), '[]'::jsonb)
  from (
    select e.action, count(*)::integer as count
    from public.bot_usage_events e
    where e.action is not null
    group by e.action
  ) x;
$$;

revoke all on function public.get_feature_usage_totals() from public, anon, authenticated;
grant execute on function public.get_feature_usage_totals() to service_role;

commit;
