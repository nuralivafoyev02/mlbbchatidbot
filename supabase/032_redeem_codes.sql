-- Redeem (promo) kodlar — admin panel → Do'kon → «Redeem kodlar», botda
-- /redeem <kod>.
--
-- Kod turlari (redeem_codes.kind):
--   full_info   — "To'liq ma'lumot" limitiga amount ta qo'shiladi
--   reset_pw    — "Parolni tiklash" limitiga amount ta qo'shiladi
--   balance     — balansga amount so'm qo'shiladi
--   topup_bonus — keyingi muvaffaqiyatli to'ldirishga amount % bonus
--                 (max_bonus — bonusning eng ko'p summasi, ixtiyoriy)
--
-- Har bir kod max_uses kishigacha ishlaydi, bitta foydalanuvchi bitta kodni
-- faqat bir marta ishlata oladi (redeem_uses unique). Kod butun harf/raqam
-- ko'rinishida saqlanadi (A-Z0-9); kiritilgan matndagi probel, chiziqcha va
-- boshqa belgilar redeem_apply ichida olib tashlanadi.
--
-- Pul/limit bilan ishlash bitta tranzaksiyada (kod qatori FOR UPDATE —
-- oxirgi bitta joyni ikki kishi bir vaqtda ololmaydi). Noto'g'ri kod
-- taxminlarining oldi: 1 soatda 10 ta noto'g'ri urinishdan keyin
-- too_many_attempts.
--
-- wallet_credit_topup qayta yoziladi: to'ldirish yozilgach foydalanuvchining
-- kutilayotgan bonusi (wallet_bonuses) shu to'ldirishga qo'shiladi.
-- 020 dan keyin ishga tushiriladi. Qayta ishga tushirish xavfsiz.

begin;

create table if not exists public.redeem_codes (
  id bigserial primary key,
  code text not null unique check (code ~ '^[A-Z0-9]{4,32}$'),
  batch_id text not null,
  kind text not null check (kind in ('full_info', 'reset_pw', 'balance', 'topup_bonus')),
  amount bigint not null check (amount > 0),
  max_bonus bigint check (max_bonus is null or max_bonus > 0),
  max_uses integer not null default 1 check (max_uses between 1 and 100000),
  used_count integer not null default 0 check (used_count >= 0),
  expires_at timestamptz,
  is_active boolean not null default true,
  note text,
  created_by text,
  created_at timestamptz not null default now(),
  constraint redeem_codes_bonus_percent check (kind <> 'topup_bonus' or amount between 1 and 100)
);

create index if not exists redeem_codes_batch_idx on public.redeem_codes (batch_id);
create index if not exists redeem_codes_created_idx on public.redeem_codes (created_at desc);

create table if not exists public.redeem_uses (
  id bigserial primary key,
  code_id bigint not null references public.redeem_codes (id) on delete cascade,
  user_id bigint not null,
  kind text not null,
  amount bigint not null,
  created_at timestamptz not null default now(),
  unique (code_id, user_id)
);

create index if not exists redeem_uses_user_idx on public.redeem_uses (user_id, created_at desc);

create table if not exists public.redeem_failures (
  id bigserial primary key,
  user_id bigint not null,
  created_at timestamptz not null default now()
);

create index if not exists redeem_failures_user_idx on public.redeem_failures (user_id, created_at desc);

create table if not exists public.wallet_bonuses (
  id bigserial primary key,
  user_id bigint not null,
  code_id bigint references public.redeem_codes (id) on delete set null,
  percent integer not null check (percent between 1 and 100),
  max_bonus bigint check (max_bonus is null or max_bonus > 0),
  status text not null default 'pending' check (status in ('pending', 'applied', 'expired')),
  expires_at timestamptz,
  topup_id bigint,
  bonus_amount bigint,
  created_at timestamptz not null default now(),
  applied_at timestamptz
);

-- Bir vaqtda bitta kutilayotgan bonus.
create unique index if not exists wallet_bonuses_one_pending
  on public.wallet_bonuses (user_id) where status = 'pending';

alter table public.redeem_codes enable row level security;
alter table public.redeem_uses enable row level security;
alter table public.redeem_failures enable row level security;
alter table public.wallet_bonuses enable row level security;

revoke all on public.redeem_codes, public.redeem_uses, public.redeem_failures, public.wallet_bonuses
  from public, anon, authenticated;
grant all on public.redeem_codes, public.redeem_uses, public.redeem_failures, public.wallet_bonuses
  to service_role;
grant usage, select on sequence public.redeem_codes_id_seq, public.redeem_uses_id_seq,
  public.redeem_failures_id_seq, public.wallet_bonuses_id_seq to service_role;

-- Balans tarixida redeem va bonus yozuvlari.
alter table public.wallet_transactions drop constraint if exists wallet_transactions_kind_check;
alter table public.wallet_transactions add constraint wallet_transactions_kind_check
  check (kind in ('topup', 'purchase', 'refund', 'admin', 'redeem', 'bonus'));

-- Limit tarixida redeem manbasi.
alter table public.quota_usage_events drop constraint if exists quota_usage_events_source_check;
alter table public.quota_usage_events add constraint quota_usage_events_source_check
  check (source in ('use', 'admin', 'purchase', 'redeem'));

-- ---------------------------------------------------------------------------
-- redeem_apply(user, kod) → jsonb
--   ok: { ok, kind, amount, code, remaining? | balance? | max_bonus?, expires_at? }
--   xato: not_found | inactive | expired | exhausted | already_used |
--         bonus_pending | user_not_found | too_many_attempts | invalid_code
-- ---------------------------------------------------------------------------
create or replace function public.redeem_apply(p_user_id bigint, p_code text)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_code text := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  v_row public.redeem_codes;
  v_remaining integer;
  v_balance bigint;
  v_fails integer;
begin
  if p_user_id is null then
    return jsonb_build_object('ok', false, 'error', 'user_not_found');
  end if;

  select count(*) into v_fails
  from public.redeem_failures
  where user_id = p_user_id and created_at > now() - interval '1 hour';

  if v_fails >= 10 then
    return jsonb_build_object('ok', false, 'error', 'too_many_attempts');
  end if;

  if length(v_code) < 4 or length(v_code) > 32 then
    insert into public.redeem_failures (user_id) values (p_user_id);
    return jsonb_build_object('ok', false, 'error', 'invalid_code');
  end if;

  select * into v_row from public.redeem_codes where code = v_code for update;

  if v_row.id is null then
    insert into public.redeem_failures (user_id) values (p_user_id);
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;

  if not v_row.is_active then
    return jsonb_build_object('ok', false, 'error', 'inactive');
  end if;

  if v_row.expires_at is not null and v_row.expires_at <= now() then
    return jsonb_build_object('ok', false, 'error', 'expired', 'expires_at', v_row.expires_at);
  end if;

  if exists (select 1 from public.redeem_uses where code_id = v_row.id and user_id = p_user_id) then
    return jsonb_build_object('ok', false, 'error', 'already_used');
  end if;

  if v_row.used_count >= v_row.max_uses then
    return jsonb_build_object('ok', false, 'error', 'exhausted');
  end if;

  if v_row.kind = 'full_info' then
    update public.bot_users
    set full_info_quota = least(coalesce(full_info_quota, 0)::bigint + v_row.amount, 2147483647)::integer,
        updated_at = now()
    where user_id = p_user_id
    returning full_info_quota into v_remaining;
  elsif v_row.kind = 'reset_pw' then
    update public.bot_users
    set reset_pw_quota = least(coalesce(reset_pw_quota, 0)::bigint + v_row.amount, 2147483647)::integer,
        updated_at = now()
    where user_id = p_user_id
    returning reset_pw_quota into v_remaining;
  elsif v_row.kind = 'balance' then
    v_balance := public._wallet_apply(p_user_id, v_row.amount, 'redeem', null, null, 'redeem ' || v_row.code);
  else
    if exists (select 1 from public.wallet_bonuses where user_id = p_user_id and status = 'pending'
               and (expires_at is null or expires_at > now())) then
      return jsonb_build_object('ok', false, 'error', 'bonus_pending');
    end if;
    update public.wallet_bonuses set status = 'expired'
    where user_id = p_user_id and status = 'pending';
    insert into public.wallet_bonuses (user_id, code_id, percent, max_bonus, expires_at)
    values (p_user_id, v_row.id, v_row.amount::integer, v_row.max_bonus, v_row.expires_at);
  end if;

  if v_row.kind in ('full_info', 'reset_pw') then
    if v_remaining is null then
      return jsonb_build_object('ok', false, 'error', 'user_not_found');
    end if;
    insert into public.quota_usage_events (user_id, kind, delta, source, remaining)
    values (p_user_id, v_row.kind, v_row.amount, 'redeem', v_remaining);
  end if;

  insert into public.redeem_uses (code_id, user_id, kind, amount)
  values (v_row.id, p_user_id, v_row.kind, v_row.amount);

  update public.redeem_codes set used_count = used_count + 1 where id = v_row.id;

  return jsonb_strip_nulls(jsonb_build_object(
    'ok', true,
    'code', v_row.code,
    'kind', v_row.kind,
    'amount', v_row.amount,
    'remaining', v_remaining,
    'balance', v_balance,
    'max_bonus', v_row.max_bonus,
    'expires_at', case when v_row.kind = 'topup_bonus' then v_row.expires_at end
  ));
end;
$$;

-- ---------------------------------------------------------------------------
-- wallet_credit_topup — 020 dagi bilan bir xil, faqat oxirida kutilayotgan
-- bonus qo'shiladi (natijada 'bonus' va 'bonus_percent').
-- ---------------------------------------------------------------------------
create or replace function public.wallet_credit_topup(
  p_provider text,
  p_txn_id text,
  p_amount bigint,
  p_paid_at timestamptz default now(),
  p_topup_id bigint default null,
  p_confirmed_by text default null,
  p_grace_minutes integer default 60
)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_topup public.wallet_topups;
  v_balance bigint;
  v_txn text := nullif(trim(coalesce(p_txn_id, '')), '');
  v_bonus public.wallet_bonuses;
  v_bonus_amount bigint := 0;
begin
  if p_amount is null or p_amount <= 0 then
    return jsonb_build_object('ok', false, 'error', 'invalid_amount');
  end if;

  if v_txn is not null and exists (
    select 1 from public.wallet_topups where provider = p_provider and provider_txn_id = v_txn
  ) then
    return jsonb_build_object('ok', true, 'status', 'duplicate');
  end if;

  if p_topup_id is not null then
    select * into v_topup from public.wallet_topups where id = p_topup_id for update;
  else
    select * into v_topup
    from public.wallet_topups
    where pay_amount = p_amount
      and status <> 'paid'
      and coalesce(p_paid_at, now()) >= created_at - interval '2 minutes'
      and coalesce(p_paid_at, now()) <= expires_at + make_interval(mins => p_grace_minutes)
    order by created_at desc
    limit 1
    for update;
  end if;

  if v_topup.id is null then
    return jsonb_build_object('ok', false, 'error', 'not_matched');
  end if;

  if v_topup.status = 'paid' then
    return jsonb_build_object('ok', true, 'status', 'already_paid', 'topup_id', v_topup.id, 'user_id', v_topup.user_id);
  end if;

  update public.wallet_topups
  set status = 'paid',
      provider = p_provider,
      provider_txn_id = v_txn,
      paid_amount = p_amount,
      paid_at = coalesce(p_paid_at, now()),
      confirmed_by = left(p_confirmed_by, 64),
      updated_at = now()
  where id = v_topup.id;

  v_balance := public._wallet_apply(v_topup.user_id, p_amount, 'topup', null, v_topup.id, p_provider);

  select * into v_bonus
  from public.wallet_bonuses
  where user_id = v_topup.user_id and status = 'pending'
  for update;

  if v_bonus.id is not null then
    if v_bonus.expires_at is not null and v_bonus.expires_at <= coalesce(p_paid_at, now()) then
      update public.wallet_bonuses set status = 'expired' where id = v_bonus.id;
    else
      v_bonus_amount := floor(p_amount * v_bonus.percent / 100.0)::bigint;
      if v_bonus.max_bonus is not null then
        v_bonus_amount := least(v_bonus_amount, v_bonus.max_bonus);
      end if;
      if v_bonus_amount > 0 then
        v_balance := public._wallet_apply(
          v_topup.user_id, v_bonus_amount, 'bonus', null, v_topup.id,
          'top-up bonus ' || v_bonus.percent || '%'
        );
      end if;
      update public.wallet_bonuses
      set status = 'applied', topup_id = v_topup.id, bonus_amount = v_bonus_amount, applied_at = now()
      where id = v_bonus.id;
    end if;
  end if;

  return jsonb_strip_nulls(jsonb_build_object(
    'ok', true,
    'status', 'credited',
    'topup_id', v_topup.id,
    'user_id', v_topup.user_id,
    'amount', p_amount,
    'balance', v_balance,
    'bonus', nullif(v_bonus_amount, 0),
    'bonus_percent', case when v_bonus_amount > 0 then v_bonus.percent end
  ));
end;
$$;

revoke all on function public.redeem_apply(bigint, text) from public, anon, authenticated;
grant execute on function public.redeem_apply(bigint, text) to service_role;
revoke all on function public.wallet_credit_topup(text, text, bigint, timestamptz, bigint, text, integer) from public, anon, authenticated;
grant execute on function public.wallet_credit_topup(text, text, bigint, timestamptz, bigint, text, integer) to service_role;

commit;

notify pgrst, 'reload schema';
