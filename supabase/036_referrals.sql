-- ---------------------------------------------------------------------------
-- Referal tizimi.
--
-- Havola: t.me/<bot>?start=ref_<telegram id>. Faqat botga yangi kirgan odam
-- bog'lanadi (referral_bind). Do'st balansini to'ldirganda wallet_credit_topup:
--   * taklif qilganga — to'ldirilgan summa minTopup dan kam bo'lmasa percent %
--     (har bir shunday to'ldirishdan);
--   * do'stning o'ziga — birinchi to'ldirishiga welcomePercent %.
-- Sozlama: bot_settings.referral_config = { enabled, percent, minTopup,
-- welcomePercent } (admin panel → Do'kon → Referal).
--
-- 032 va 035 dan keyin ishga tushiriladi. wallet_credit_topup 032 dagi bilan
-- bir xil, faqat referal qismi qo'shilgan: referalsiz foydalanuvchilarda hech
-- narsa o'zgarmaydi. Qayta ishga tushirish xavfsiz.
-- ---------------------------------------------------------------------------
begin;

create table if not exists public.referrals (
  user_id bigint primary key,
  referrer_id bigint not null,
  welcome_topup_id bigint,
  created_at timestamptz not null default now(),
  check (user_id <> referrer_id)
);
create index if not exists referrals_referrer_idx on public.referrals (referrer_id, created_at desc);

create table if not exists public.referral_rewards (
  id bigserial primary key,
  referrer_id bigint not null,
  user_id bigint not null,
  topup_id bigint not null unique,
  topup_amount bigint not null,
  percent integer not null,
  amount bigint not null check (amount > 0),
  created_at timestamptz not null default now()
);
create index if not exists referral_rewards_referrer_idx on public.referral_rewards (referrer_id, created_at desc);

alter table public.referrals enable row level security;
alter table public.referral_rewards enable row level security;
revoke all on public.referrals, public.referral_rewards from public, anon, authenticated;
grant all on public.referrals, public.referral_rewards to service_role;
grant usage, select on sequence public.referral_rewards_id_seq to service_role;

alter table public.wallet_transactions drop constraint if exists wallet_transactions_kind_check;
alter table public.wallet_transactions add constraint wallet_transactions_kind_check
  check (kind in ('topup', 'purchase', 'refund', 'admin', 'redeem', 'bonus', 'referral'));

-- Sozlama + standart qiymatlar (api/_referral.js bilan bir xil). Noto'g'ri
-- qiymat to'lovni yiqitmasin — standartga qaytadi.
create or replace function public.referral_settings()
returns jsonb
language sql
stable
set search_path = public
as $$
  with s as (select (select value from public.bot_settings where key = 'referral_config') as v)
  select jsonb_build_object(
    'enabled', coalesce(v->>'enabled', 'true') <> 'false',
    'percent', case when v->>'percent' ~ '^([0-9]|[1-4][0-9]|50)$' then (v->>'percent')::integer else 10 end,
    'minTopup', case when v->>'minTopup' ~ '^[0-9]{1,9}$' then (v->>'minTopup')::bigint else 50000 end,
    'welcomePercent', case when v->>'welcomePercent' ~ '^([0-9]|[1-4][0-9]|50)$' then (v->>'welcomePercent')::integer else 10 end
  )
  from s;
$$;

-- Yangi foydalanuvchini bog'lash. "Yangi": bot_users'da yo'q yoki shu
-- 30 daqiqada paydo bo'lgan (track_bot_user /start bilan bir vaqtda yozadi).
create or replace function public.referral_bind(p_user_id bigint, p_referrer_id bigint)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_count integer;
begin
  if p_user_id is null or p_referrer_id is null or p_user_id <= 0 or p_referrer_id <= 0 then
    return jsonb_build_object('ok', false, 'error', 'invalid');
  end if;
  if p_user_id = p_referrer_id then
    return jsonb_build_object('ok', false, 'error', 'self');
  end if;
  if not (public.referral_settings()->>'enabled')::boolean then
    return jsonb_build_object('ok', false, 'error', 'disabled');
  end if;
  if not exists (select 1 from public.bot_users where user_id = p_referrer_id and not is_blocked) then
    return jsonb_build_object('ok', false, 'error', 'referrer_not_found');
  end if;
  if exists (select 1 from public.bot_users where user_id = p_user_id and first_seen_at < now() - interval '30 minutes')
    or exists (select 1 from public.wallet_topups where user_id = p_user_id and status = 'paid')
  then
    return jsonb_build_object('ok', false, 'error', 'not_new');
  end if;
  -- Ikki yangi odam bir-birini taklif qila olmaydi.
  if exists (select 1 from public.referrals where user_id = p_referrer_id and referrer_id = p_user_id) then
    return jsonb_build_object('ok', false, 'error', 'mutual');
  end if;

  insert into public.referrals (user_id, referrer_id)
  values (p_user_id, p_referrer_id)
  on conflict (user_id) do nothing;
  get diagnostics v_count = row_count;
  if v_count = 0 then
    return jsonb_build_object('ok', false, 'error', 'already_bound');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

-- Kabinet va /referral uchun: qoidalar + foydalanuvchining natijalari.
create or replace function public.referral_info(p_user_id bigint)
returns jsonb
language sql
stable
set search_path = public
as $$
  select public.referral_settings() || jsonb_build_object(
    'invited', (select count(*) from public.referrals where referrer_id = p_user_id),
    'paying', (select count(distinct user_id) from public.referral_rewards where referrer_id = p_user_id),
    'earned', (select coalesce(sum(amount), 0) from public.referral_rewards where referrer_id = p_user_id)
  );
$$;

-- Admin panel: umumiy natija va eng faol 10 ta taklifchi.
create or replace function public.referral_admin_stats()
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'invited', (select count(*) from public.referrals),
    'paying', (select count(distinct user_id) from public.referral_rewards),
    'topups', (select coalesce(sum(topup_amount), 0) from public.referral_rewards),
    'rewards', (select coalesce(sum(amount), 0) from public.referral_rewards),
    'top', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.earned desc, x.invited desc), '[]'::jsonb)
      from (
        select r.referrer_id::text as user_id, u.username, u.first_name, count(*) as invited,
          coalesce((select sum(w.amount) from public.referral_rewards w where w.referrer_id = r.referrer_id), 0) as earned
        from public.referrals r
        left join public.bot_users u on u.user_id = r.referrer_id
        group by r.referrer_id, u.username, u.first_name
        order by earned desc, invited desc
        limit 10
      ) x
    )
  );
$$;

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
  v_bonus_percent integer;
  v_ref public.referrals;
  v_cfg jsonb;
  v_ref_amount bigint := 0;
  v_ref_balance bigint;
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
  if v_bonus_amount > 0 then
    v_bonus_percent := v_bonus.percent;
  end if;

  -- Referal: do'st to'ldirdi. Hammasi shu tranzaksiyada — to'lov bir marta
  -- yozilgani uchun mukofot ham faqat bir marta beriladi.
  select * into v_ref from public.referrals where user_id = v_topup.user_id for update;
  if v_ref.user_id is not null then
    v_cfg := public.referral_settings();
    if (v_cfg->>'enabled')::boolean then
      -- Yangi mijozga birinchi to'ldirish bonusi (promo bonus bilan qo'shilmaydi —
      -- unda keyingi to'ldirishga qoladi).
      if v_ref.welcome_topup_id is null and v_bonus_amount = 0 then
        v_bonus_amount := floor(p_amount * (v_cfg->>'welcomePercent')::integer / 100.0)::bigint;
        if v_bonus_amount > 0 then
          v_bonus_percent := (v_cfg->>'welcomePercent')::integer;
          v_balance := public._wallet_apply(
            v_topup.user_id, v_bonus_amount, 'bonus', null, v_topup.id,
            'referral welcome ' || v_bonus_percent || '%'
          );
          update public.referrals set welcome_topup_id = v_topup.id where user_id = v_ref.user_id;
        end if;
      end if;

      -- Taklif qilganga foiz.
      if p_amount >= (v_cfg->>'minTopup')::bigint
        and not exists (select 1 from public.bot_users where user_id = v_ref.referrer_id and is_blocked)
      then
        v_ref_amount := floor(p_amount * (v_cfg->>'percent')::integer / 100.0)::bigint;
        if v_ref_amount > 0 then
          insert into public.referral_rewards (referrer_id, user_id, topup_id, topup_amount, percent, amount)
          values (v_ref.referrer_id, v_ref.user_id, v_topup.id, p_amount, (v_cfg->>'percent')::integer, v_ref_amount);
          v_ref_balance := public._wallet_apply(
            v_ref.referrer_id, v_ref_amount, 'referral', null, v_topup.id,
            'referral ' || (v_cfg->>'percent') || '%'
          );
        end if;
      end if;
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
    'bonus_percent', case when v_bonus_amount > 0 then v_bonus_percent end,
    'referral', case when v_ref_amount > 0 then jsonb_build_object(
      'referrer_id', v_ref.referrer_id,
      'amount', v_ref_amount,
      'percent', (v_cfg->>'percent')::integer,
      'balance', v_ref_balance
    ) end
  ));
end;
$$;

revoke all on function public.referral_settings() from public, anon, authenticated;
revoke all on function public.referral_bind(bigint, bigint) from public, anon, authenticated;
revoke all on function public.referral_info(bigint) from public, anon, authenticated;
revoke all on function public.referral_admin_stats() from public, anon, authenticated;
revoke all on function public.wallet_credit_topup(text, text, bigint, timestamptz, bigint, text, integer) from public, anon, authenticated;
grant execute on function public.referral_settings() to service_role;
grant execute on function public.referral_bind(bigint, bigint) to service_role;
grant execute on function public.referral_info(bigint) to service_role;
grant execute on function public.referral_admin_stats() to service_role;
grant execute on function public.wallet_credit_topup(text, text, bigint, timestamptz, bigint, text, integer) to service_role;

commit;

notify pgrst, 'reload schema';
