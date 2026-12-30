-- ---------------------------------------------------------------------------
-- Pullik xizmatlar bahosi va izohlari (api/_reviews.js).
--
-- service_reviews — har bir muvaffaqiyatli xizmatga bitta qator. Qator xizmat
-- tugaganda rating'siz yoziladi, bot foydalanuvchidan 1–5 yulduz so'raydi;
-- baho ham, izoh ham faqat bir marta qo'yiladi. hidden = true — izoh
-- Mini App'da ko'rinmaydi (haqorat va h.k. uchun, qo'lda qo'yiladi).
--
-- service_review_prefs — "Anonim izoh" kaliti (kabinet → Sozlamalar yoki
-- botdagi tugma). Odam bo'yicha bitta: yoqilsa eski izohlardagi ism ham
-- yashiriladi.
--
-- Faqat yangi jadvallar — mavjudlariga tegmaydi. Qayta ishga tushirish xavfsiz.
-- ---------------------------------------------------------------------------
begin;

create table if not exists public.service_reviews (
  id bigserial primary key,
  service text not null check (service in ('device_logout', 'change_email', 'unbind')),
  user_id bigint not null,
  first_name text,
  rating smallint check (rating between 1 and 5),
  comment text check (char_length(comment) <= 500),
  hidden boolean not null default false,
  created_at timestamptz not null default now(),
  rated_at timestamptz,
  check ((rating is null) = (rated_at is null)),
  check (comment is null or rating is not null)
);

create index if not exists service_reviews_public_idx
  on public.service_reviews (service, rated_at desc, id desc)
  where rating is not null and not hidden;

create table if not exists public.service_review_prefs (
  user_id bigint primary key,
  anonymous boolean not null default false,
  updated_at timestamptz not null default now()
);

alter table public.service_reviews enable row level security;
alter table public.service_review_prefs enable row level security;
revoke all on public.service_reviews, public.service_review_prefs from public, anon, authenticated;
grant all on public.service_reviews, public.service_review_prefs to service_role;
grant usage, select on sequence public.service_reviews_id_seq to service_role;

-- Mini App uchun ro'yxat: eng yangisi birinchi. Foydalanuvchi ID'si hech qachon
-- qaytmaydi, anonim bo'lsa ism ham.
create or replace function public.service_reviews_list(p_service text, p_limit integer default 10, p_offset integer default 0)
returns jsonb
language sql
stable
set search_path = public
as $$
  with visible as (
    select r.id, r.rating, r.comment, r.rated_at, r.first_name, coalesce(p.anonymous, false) as anonymous
    from public.service_reviews r
    left join public.service_review_prefs p on p.user_id = r.user_id
    where r.service = p_service and r.rating is not null and not r.hidden
  ),
  page as (
    select * from visible
    order by rated_at desc, id desc
    limit least(greatest(p_limit, 1), 50) offset greatest(p_offset, 0)
  )
  select jsonb_build_object(
    'count', (select count(*) from visible),
    'average', (select round(avg(rating), 1) from visible),
    'items', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'rating', rating,
        'comment', comment,
        'anonymous', anonymous,
        'name', case when anonymous then null else first_name end,
        'rated_at', rated_at
      ) order by rated_at desc, id desc), '[]'::jsonb)
      from page
    )
  );
$$;

revoke all on function public.service_reviews_list(text, integer, integer) from public, anon, authenticated;
grant execute on function public.service_reviews_list(text, integer, integer) to service_role;

commit;

notify pgrst, 'reload schema';
