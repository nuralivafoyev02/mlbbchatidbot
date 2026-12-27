-- «Platformani uzish» (unbind) xizmati jurnali: reseller_service_events
-- jadvaliga yangi xizmat turi va platforma nomi (Google, Facebook...) ustuni.
--
-- 034 dan keyin ishga tushiriladi. Bu bajarilmaguncha xizmatning o'zi ishlaydi,
-- lekin admin panel → Do'kon → «Platformani uzish» → «Tarix» bo'sh turadi.
-- Mavjud qatorlar o'zgarmaydi. Qayta ishga tushirish xavfsiz.

begin;

alter table public.reseller_service_events
  add column if not exists platform text;

alter table public.reseller_service_events
  drop constraint if exists reseller_service_events_service_check;
alter table public.reseller_service_events
  add constraint reseller_service_events_service_check
  check (service in ('device_logout', 'change_email', 'unbind'));

commit;

-- PostgREST yangi ustunni darhol ko'rsin.
notify pgrst, 'reload schema';
