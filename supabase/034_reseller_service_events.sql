-- Device logout va email almashtirish jurnali — admin panel → Do'kon →
-- «Device logout» / «Email almashtirish» ichidagi «Tarix» ro'yxati.
--
-- Har bir bosqich (send-code, verify-code1, ..., start, login, confirm, ...)
-- natijasi bitta qator: success yoki error, sabab (reason), bizning HTTP
-- javobimiz (http_status), provayder HTTP holati (provider_status) va
-- provayder matni (provider_message). Parol va tasdiqlash kodlari HECH QACHON
-- yozilmaydi.
--
-- Faqat service_role (Vercel API) o'qiydi/yozadi. 30 kundan eski qatorlarni
-- istalgan payt o'chirish mumkin — boshqa jadvallar bunga bog'liq emas.
-- Qayta ishga tushirish xavfsiz.

begin;

create table if not exists public.reseller_service_events (
  id bigserial primary key,
  service text not null check (service in ('device_logout', 'change_email')),
  step text not null default '',
  status text not null check (status in ('success', 'error')),
  reason text,
  http_status integer,
  provider_status integer,
  provider_message text,
  user_id text not null,
  username text,
  first_name text,
  email text,
  new_email text,
  amount bigint,
  created_at timestamptz not null default now()
);

create index if not exists reseller_service_events_service_id_idx
  on public.reseller_service_events (service, id desc);
create index if not exists reseller_service_events_user_idx
  on public.reseller_service_events (user_id, id desc);

alter table public.reseller_service_events enable row level security;

revoke all on public.reseller_service_events from public, anon, authenticated;
grant all on public.reseller_service_events to service_role;
grant usage, select on sequence public.reseller_service_events_id_seq to service_role;

commit;
