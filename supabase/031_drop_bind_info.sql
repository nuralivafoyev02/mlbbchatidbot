-- Ulanmalar (bind info) funksiyasi 2026-11-30 da koddan butunlay olib
-- tashlangan. Bu migratsiya bazadagi qoldiqlarni tozalaydi:
--   • bot_users: bind_info_checks_today, last_bind_info_check_date,
--     custom_bind_limit ustunlari (004, 006)
--   • check_and_consume_bind_limit, check_bind_limit_only,
--     set_custom_bind_limit funksiyalari (004–006)
--   • quota_usage_events.kind dagi 'bind_info' qiymati (018) — bazada
--     bunday yozuv yo'q (2026-11-30 tekshirilgan).
--
-- Baza prod va dev uchun umumiy: bot, Worker, Vercel va admin panel bu
-- ustun/funksiyalarni ishlatmaydi. Ustunlar CASCADE'siz o'chiriladi — biror
-- view ularga bog'liq bo'lsa, migratsiya xato bilan to'xtaydi va hech narsa
-- o'zgarmaydi. Qayta ishga tushirish xavfsiz.

begin;

drop function if exists public.check_and_consume_bind_limit(bigint, integer);
drop function if exists public.check_bind_limit_only(bigint, integer);
drop function if exists public.set_custom_bind_limit(bigint, integer);

alter table public.bot_users
  drop column if exists bind_info_checks_today,
  drop column if exists last_bind_info_check_date,
  drop column if exists custom_bind_limit;

delete from public.quota_usage_events where kind = 'bind_info';
alter table public.quota_usage_events
  drop constraint if exists quota_usage_events_kind_check;
alter table public.quota_usage_events
  add constraint quota_usage_events_kind_check
  check (kind in ('full_info', 'reset_pw'));

commit;

notify pgrst, 'reload schema';
