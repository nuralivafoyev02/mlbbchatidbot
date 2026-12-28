-- ---------------------------------------------------------------------------
-- Referal: eng kam summa (minTopup) endi IKKALA bonusga ham tegishli —
-- taklif qilganga ham, yangi mijozning birinchi bonusiga ham. Kamroq to'ldirish
-- yangi mijoz bonusini sarflamaydi: u birinchi mos to'ldirishgacha kutadi.
--
-- topup_bonus_preview(user) — to'ldirish oynasi uchun: keyingi to'ldirishda
-- qaysi bonus ishlaydi (promo kod yoki referal). Hisob wallet_credit_topup
-- bilan bir xil tartibda.
--
-- 036 dan keyin ishga tushiriladi. Qayta ishga tushirish xavfsiz.
-- ---------------------------------------------------------------------------
begin;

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
      -- unda keyingi to'ldirishga qoladi). Eng kam summa ikkala tomon uchun bir
      -- xil: undan kam to'ldirish bonusni sarflamaydi.
      if v_ref.welcome_topup_id is null and v_bonus_amount = 0
        and p_amount >= (v_cfg->>'minTopup')::bigint
      then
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
      'balance', v_ref_balance,
      'friend', (select coalesce(nullif(trim(first_name), ''), '@' || username) from public.bot_users where user_id = v_ref.user_id)
    ) end
  ));
end;
$$;

create or replace function public.topup_bonus_preview(p_user_id bigint)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  v_bonus public.wallet_bonuses;
  v_cfg jsonb;
begin
  select * into v_bonus from public.wallet_bonuses
  where user_id = p_user_id and status = 'pending' and (expires_at is null or expires_at > now());
  if v_bonus.id is not null then
    return jsonb_build_object('source', 'promo', 'percent', v_bonus.percent, 'min', 0, 'max', v_bonus.max_bonus);
  end if;

  v_cfg := public.referral_settings();
  if (v_cfg->>'enabled')::boolean and (v_cfg->>'welcomePercent')::integer > 0
    and exists (select 1 from public.referrals where user_id = p_user_id and welcome_topup_id is null)
  then
    return jsonb_build_object('source', 'referral', 'percent', (v_cfg->>'welcomePercent')::integer,
      'min', (v_cfg->>'minTopup')::bigint, 'max', null);
  end if;
  return jsonb_build_object('source', null);
end;
$$;

revoke all on function public.topup_bonus_preview(bigint) from public, anon, authenticated;
grant execute on function public.topup_bonus_preview(bigint) to service_role;
revoke all on function public.wallet_credit_topup(text, text, bigint, timestamptz, bigint, text, integer) from public, anon, authenticated;
grant execute on function public.wallet_credit_topup(text, text, bigint, timestamptz, bigint, text, integer) to service_role;

commit;

notify pgrst, 'reload schema';
