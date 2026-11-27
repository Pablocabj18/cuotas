-- 0300 · Operaciones de negocio (RPC). Única vía de escritura para dinero, membresías y accesos.
--
-- Todas las funciones:
--  * son security definer con search_path vacío (nombres siempre calificados);
--  * verifican el rol del usuario EN ESE gimnasio con app.require_role();
--  * buscan cada recurso por (id, gym_id): un id de otro gimnasio responde igual que uno inexistente;
--  * bloquean la fila del socio (FOR UPDATE) antes de tocar su dinero o sus accesos, lo que
--    serializa operaciones concurrentes sobre el mismo socio;
--  * aceptan una idempotency_key: reintentar la misma operación no la duplica.
--
-- Errores: el mensaje es un código estable ('forbidden', 'member_not_found', ...) que el
-- frontend traduce. errcode 42501 = permisos (PostgREST lo devuelve como 403).

-- ---------- Utilidades internas ----------
create or replace function app.gym_today(p_gym uuid) returns date
language sql stable security definer set search_path = '' as $$
  select (now() at time zone g.timezone)::date from public.gyms g where g.id = p_gym
$$;

create or replace function app.term_end(p_start date, p_unit public.duration_unit, p_count int) returns date
language sql immutable set search_path = '' as $$
  select (p_start + case p_unit
    when 'day' then make_interval(days => p_count)
    when 'week' then make_interval(weeks => p_count)
    when 'month' then make_interval(months => p_count)
    when 'year' then make_interval(years => p_count)
  end)::date - 1
$$;

create or replace function app.fail(p_code text) returns void
language plpgsql set search_path = '' as $$
begin raise exception '%', p_code using errcode = 'P0001'; end $$;

create or replace function app.lock_member(p_gym uuid, p_member uuid) returns public.members
language plpgsql security definer set search_path = '' as $$
declare v public.members;
begin
  select * into v from public.members where id = p_member and gym_id = p_gym for update;
  if not found then perform app.fail('member_not_found'); end if;
  return v;
end $$;

-- Saldo de una obligación (sin pasar por RLS: se usa dentro de funciones ya autorizadas).
create or replace function app.charge_balance(p_charge uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  select case when c.status = 'void' then 0 else greatest(
    c.amount
    + coalesce((select sum(a.amount) from public.charge_adjustments a where a.charge_id = c.id and a.kind = 'surcharge'), 0)
    - coalesce((select sum(a.amount) from public.charge_adjustments a where a.charge_id = c.id and a.kind = 'discount'), 0)
    - coalesce((select sum(pa.amount) from public.payment_allocations pa
                join public.payments p on p.id = pa.payment_id and p.status = 'confirmed'
                where pa.charge_id = c.id), 0), 0) end
  from public.charges c where c.id = p_charge
$$;

-- Imputa lo disponible de un pago a obligaciones abiertas del socio, de la más vieja a la más nueva.
-- Si se pasan p_charge_ids, sólo a esas. Requiere que el socio ya esté bloqueado.
create or replace function app.allocate_payment(p_payment uuid, p_charge_ids uuid[] default null)
returns numeric
language plpgsql security definer set search_path = '' as $$
declare
  v_pay public.payments;
  v_left numeric;
  v_bal numeric;
  v_take numeric;
  c record;
begin
  select * into v_pay from public.payments where id = p_payment;
  if v_pay.status <> 'confirmed' then return 0; end if;
  v_left := v_pay.amount - coalesce((select sum(amount) from public.payment_allocations where payment_id = p_payment), 0);
  for c in
    select ch.id from public.charges ch
    where ch.gym_id = v_pay.gym_id and ch.member_id = v_pay.member_id and ch.status = 'open'
      and (p_charge_ids is null or ch.id = any (p_charge_ids))
    order by ch.due_date, ch.created_at
  loop
    exit when v_left <= 0;
    v_bal := app.charge_balance(c.id);
    continue when v_bal <= 0;
    v_take := least(v_left, v_bal);
    insert into public.payment_allocations (gym_id, payment_id, charge_id, amount, created_by)
    values (v_pay.gym_id, p_payment, c.id, v_take, auth.uid());
    v_left := v_left - v_take;
  end loop;
  return v_pay.amount - v_left;
end $$;

-- Aplica el saldo a favor del socio (pagos anticipados) a sus deudas abiertas.
create or replace function app.apply_credit(p_gym uuid, p_member uuid) returns numeric
language plpgsql security definer set search_path = '' as $$
declare v_total numeric := 0; p record;
begin
  for p in
    select pay.id from public.payments pay
    where pay.gym_id = p_gym and pay.member_id = p_member and pay.status = 'confirmed'
      and pay.amount > coalesce((select sum(amount) from public.payment_allocations where payment_id = pay.id), 0)
    order by pay.received_at, pay.receipt_number
  loop
    v_total := v_total + app.allocate_payment(p.id);
  end loop;
  return v_total;
end $$;

-- Crea una membresía (foto del producto) y su obligación de pago. No valida roles: interno.
create or replace function app.create_membership_term(
  p_gym uuid, p_member uuid, p_product public.products, p_start date, p_auto_renew boolean,
  p_renewed_from uuid, p_idempotency_key uuid
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_gym public.gyms;
  v_id uuid;
  v_end date := app.term_end(p_start, p_product.duration_unit, p_product.duration_count);
  v_due date;
begin
  select * into v_gym from public.gyms where id = p_gym;
  insert into public.memberships (
    gym_id, member_id, product_id, product_name, kind, price, start_date, end_date,
    visits_total, max_visits_per_day, allowed_weekdays, access_start, access_end, allowed_branch_ids,
    auto_renew, renewed_from, idempotency_key, created_by)
  values (
    p_gym, p_member, p_product.id, p_product.name, p_product.kind, p_product.price, p_start, v_end,
    p_product.visits_included, p_product.max_visits_per_day, p_product.allowed_weekdays,
    p_product.access_start, p_product.access_end,
    nullif(array(select pb.branch_id from public.product_branches pb where pb.product_id = p_product.id), '{}'),
    p_auto_renew, p_renewed_from, p_idempotency_key, auth.uid())
  returning id into v_id;

  if p_product.price > 0 then
    -- Las cuotas vencen el día configurado del mes; los pases se pagan al empezar.
    v_due := case when p_product.kind = 'membership'
      then greatest(p_start, make_date(extract(year from p_start)::int, extract(month from p_start)::int, v_gym.due_day))
      else p_start end;
    insert into public.charges (gym_id, member_id, membership_id, description, period, amount, due_date, created_by)
    values (p_gym, p_member, v_id,
            p_product.name || ' · ' || to_char(p_start, 'DD/MM/YYYY') || ' al ' || to_char(v_end, 'DD/MM/YYYY'),
            to_char(p_start, 'YYYY-MM'), p_product.price, v_due, auth.uid());
  end if;
  return v_id;
end $$;

-- ---------- Gimnasios y equipo ----------
create or replace function public.create_gym(p_name text, p_slug text, p_timezone text default 'America/Argentina/Buenos_Aires')
returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_gym uuid;
begin
  if auth.uid() is null then raise exception 'not_authenticated' using errcode = '42501'; end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = p_timezone) then
    perform app.fail('invalid_timezone');
  end if;
  insert into public.gyms (name, slug, timezone) values (btrim(p_name), lower(btrim(p_slug)), p_timezone)
  returning id into v_gym;
  insert into public.gym_counters (gym_id) values (v_gym);
  insert into public.staff_memberships (gym_id, user_id, role) values (v_gym, auth.uid(), 'owner');
  insert into public.branches (gym_id, name) values (v_gym, 'Sede principal');
  return v_gym;
exception when unique_violation then
  perform app.fail('slug_taken');
end $$;

-- Alta/cambio de un empleado. El usuario debe existir en Auth (las invitaciones por email
-- requieren una Edge Function con service role: pendiente).
create or replace function public.set_staff(
  p_gym uuid, p_email text, p_role public.staff_role, p_branch uuid default null, p_active boolean default true
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_me public.staff_memberships := app.require_role(p_gym, app.roles_manage());
  v_user uuid;
  v_existing public.staff_memberships;
  v_id uuid;
begin
  select id into v_user from auth.users where lower(email) = lower(btrim(p_email));
  if v_user is null then perform app.fail('user_not_found'); end if;
  if v_user = auth.uid() then perform app.fail('cannot_change_own_role'); end if;
  if p_branch is not null and not exists (select 1 from public.branches where id = p_branch and gym_id = p_gym) then
    perform app.fail('branch_not_found');
  end if;

  select * into v_existing from public.staff_memberships where gym_id = p_gym and user_id = v_user for update;
  -- Un admin no puede crear ni tocar owners/admins.
  if v_me.role = 'admin' and (p_role in ('owner', 'admin') or v_existing.role in ('owner', 'admin')) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  insert into public.staff_memberships (gym_id, user_id, role, branch_id, active)
  values (p_gym, v_user, p_role, p_branch, p_active)
  on conflict (gym_id, user_id) do update set role = excluded.role, branch_id = excluded.branch_id, active = excluded.active
  returning id into v_id;

  if not exists (select 1 from public.staff_memberships where gym_id = p_gym and role = 'owner' and active) then
    perform app.fail('last_owner');
  end if;
  return v_id;
end $$;

-- ---------- Membresías ----------
create or replace function public.sell_membership(
  p_gym uuid, p_member uuid, p_product uuid, p_idempotency_key uuid,
  p_start date default null, p_auto_renew boolean default null,
  p_discount numeric default 0, p_discount_reason text default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_member public.members;
  v_product public.products;
  v_id uuid;
  v_charge uuid;
  v_start date := coalesce(p_start, app.gym_today(p_gym));
begin
  perform app.require_role(p_gym, app.roles_front());
  if p_idempotency_key is null then perform app.fail('idempotency_key_required'); end if;
  v_member := app.lock_member(p_gym, p_member);

  select id into v_id from public.memberships where gym_id = p_gym and idempotency_key = p_idempotency_key;
  if v_id is not null then return v_id; end if;

  if v_member.status <> 'active' then perform app.fail('member_inactive'); end if;
  select * into v_product from public.products where id = p_product and gym_id = p_gym and active;
  if not found then perform app.fail('product_not_found'); end if;
  if v_start < app.gym_today(p_gym) - 60 then perform app.fail('start_date_too_old'); end if;
  if coalesce(p_discount, 0) < 0 or round(coalesce(p_discount, 0), 2) <> coalesce(p_discount, 0) then
    perform app.fail('invalid_amount');
  end if;
  if coalesce(p_discount, 0) > v_product.price then perform app.fail('discount_exceeds_total'); end if;
  if coalesce(p_discount, 0) > 0 and char_length(btrim(coalesce(p_discount_reason, ''))) < 3 then
    perform app.fail('reason_required');
  end if;

  v_id := app.create_membership_term(p_gym, p_member, v_product, v_start,
    coalesce(p_auto_renew, v_product.auto_renew_default), null, p_idempotency_key);

  if coalesce(p_discount, 0) > 0 then
    select id into v_charge from public.charges where membership_id = v_id and status = 'open';
    insert into public.charge_adjustments (gym_id, charge_id, kind, amount, reason, created_by)
    values (p_gym, v_charge, 'discount', p_discount, btrim(p_discount_reason), auth.uid());
  end if;

  perform app.apply_credit(p_gym, p_member);
  return v_id;
end $$;

create or replace function public.cancel_membership(p_gym uuid, p_membership uuid, p_reason text)
returns void
language plpgsql security definer set search_path = '' as $$
declare v public.memberships;
begin
  perform app.require_role(p_gym, app.roles_manage());
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then perform app.fail('reason_required'); end if;
  select * into v from public.memberships where id = p_membership and gym_id = p_gym;
  if not found then perform app.fail('membership_not_found'); end if;
  perform app.lock_member(p_gym, v.member_id);
  if v.status = 'cancelled' then perform app.fail('membership_already_cancelled'); end if;
  update public.memberships
  set status = 'cancelled', auto_renew = false, cancelled_at = now(), cancelled_by = auth.uid(), cancel_reason = btrim(p_reason)
  where id = p_membership;
end $$;

-- Renueva membresías con renovación automática cuyo período termina dentro de 7 días.
-- Idempotente: renewed_from es único, una membresía se renueva una sola vez.
create or replace function app.renew_memberships_internal(p_gym uuid, p_as_of date) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_count int := 0;
  v_product public.products;
  v_new uuid;
  m record;
begin
  loop
    v_new := null;
    for m in
      select ms.* from public.memberships ms
      join public.members mb on mb.id = ms.member_id and mb.status = 'active'
      where ms.gym_id = p_gym and ms.status = 'active' and ms.auto_renew
        and ms.end_date < p_as_of + 7
        and not exists (select 1 from public.memberships r where r.renewed_from = ms.id)
      order by ms.end_date
    loop
      perform app.lock_member(p_gym, m.member_id);
      select * into v_product from public.products where id = m.product_id and gym_id = p_gym and active;
      continue when not found;
      v_new := app.create_membership_term(p_gym, m.member_id, v_product, m.end_date + 1, true, m.id, null);
      perform app.apply_credit(p_gym, m.member_id);
      v_count := v_count + 1;
    end loop;
    exit when v_new is null; -- se repite si quedaron períodos atrasados por renovar
  end loop;
  return v_count;
end $$;

create or replace function public.renew_memberships(p_gym uuid, p_as_of date default null) returns integer
language plpgsql security definer set search_path = '' as $$
begin
  perform app.require_role(p_gym, app.roles_money());
  return app.renew_memberships_internal(p_gym, coalesce(p_as_of, app.gym_today(p_gym)));
end $$;

-- ---------- Obligaciones ----------
create or replace function public.create_charge(
  p_gym uuid, p_member uuid, p_description text, p_amount numeric, p_due_date date, p_idempotency_key uuid
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  perform app.require_role(p_gym, app.roles_money());
  if p_idempotency_key is null then perform app.fail('idempotency_key_required'); end if;
  perform app.lock_member(p_gym, p_member);
  select id into v_id from public.charges where gym_id = p_gym and idempotency_key = p_idempotency_key;
  if v_id is not null then return v_id; end if;
  if p_amount is null or p_amount <= 0 or p_amount > 99999999 or round(p_amount, 2) <> p_amount then
    perform app.fail('invalid_amount');
  end if;
  insert into public.charges (gym_id, member_id, description, period, amount, due_date, idempotency_key, created_by)
  values (p_gym, p_member, btrim(p_description), to_char(p_due_date, 'YYYY-MM'), p_amount, p_due_date, p_idempotency_key, auth.uid())
  returning id into v_id;
  perform app.apply_credit(p_gym, p_member);
  return v_id;
end $$;

create or replace function public.add_charge_adjustment(
  p_gym uuid, p_charge uuid, p_kind public.adjustment_kind, p_amount numeric, p_reason text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_charge public.charges; v_id uuid;
begin
  perform app.require_role(p_gym, case when p_kind = 'discount' then app.roles_manage() else app.roles_money() end);
  select * into v_charge from public.charges where id = p_charge and gym_id = p_gym;
  if not found then perform app.fail('charge_not_found'); end if;
  perform app.lock_member(p_gym, v_charge.member_id);
  if v_charge.status <> 'open' then perform app.fail('charge_not_open'); end if;
  if p_amount is null or p_amount <= 0 or round(p_amount, 2) <> p_amount then perform app.fail('invalid_amount'); end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then perform app.fail('reason_required'); end if;
  if p_kind = 'discount' and p_amount > app.charge_balance(p_charge) then perform app.fail('discount_exceeds_total'); end if;
  insert into public.charge_adjustments (gym_id, charge_id, kind, amount, reason, created_by)
  values (p_gym, p_charge, p_kind, p_amount, btrim(p_reason), auth.uid()) returning id into v_id;
  return v_id;
end $$;

create or replace function public.void_charge(p_gym uuid, p_charge uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_charge public.charges;
begin
  perform app.require_role(p_gym, app.roles_manage());
  select * into v_charge from public.charges where id = p_charge and gym_id = p_gym;
  if not found then perform app.fail('charge_not_found'); end if;
  perform app.lock_member(p_gym, v_charge.member_id);
  if v_charge.status <> 'open' then perform app.fail('charge_not_open'); end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then perform app.fail('reason_required'); end if;
  if exists (select 1 from public.payment_allocations pa join public.payments p on p.id = pa.payment_id
             where pa.charge_id = p_charge and p.status = 'confirmed') then
    perform app.fail('charge_has_payments');
  end if;
  update public.charges set status = 'void', voided_at = now(), voided_by = auth.uid(), void_reason = btrim(p_reason)
  where id = p_charge;
end $$;

-- ---------- Pagos ----------
create or replace function public.register_payment(
  p_gym uuid, p_member uuid, p_amount numeric, p_method public.payment_method, p_idempotency_key uuid,
  p_received_at timestamptz default null, p_branch uuid default null, p_reference text default null,
  p_notes text default null, p_charge_ids uuid[] default null
) returns table (payment_id uuid, receipt_number bigint, allocated numeric, unallocated numeric)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_existing public.payments;
  v_receipt bigint;
  v_id uuid;
  v_alloc numeric;
  v_at timestamptz := coalesce(p_received_at, now());
begin
  perform app.require_role(p_gym, app.roles_front());
  if p_idempotency_key is null then perform app.fail('idempotency_key_required'); end if;
  perform app.lock_member(p_gym, p_member);

  select * into v_existing from public.payments where gym_id = p_gym and idempotency_key = p_idempotency_key;
  if found then
    if v_existing.member_id <> p_member or v_existing.amount <> p_amount then perform app.fail('idempotency_conflict'); end if;
    return query select pb.payment_id, v_existing.receipt_number, pb.allocated, pb.unallocated
      from public.payment_balances pb where pb.payment_id = v_existing.id;
    return;
  end if;

  if p_amount is null or p_amount <= 0 or p_amount > 99999999 or round(p_amount, 2) <> p_amount then
    perform app.fail('invalid_amount');
  end if;
  if v_at > now() + interval '5 minutes' then perform app.fail('date_in_future'); end if;
  if v_at < now() - interval '400 days' then perform app.fail('date_too_old'); end if;
  if p_branch is not null and not exists (select 1 from public.branches where id = p_branch and gym_id = p_gym) then
    perform app.fail('branch_not_found');
  end if;
  if p_charge_ids is not null and exists (
    select 1 from unnest(p_charge_ids) cid
    where not exists (select 1 from public.charges c where c.id = cid and c.gym_id = p_gym and c.member_id = p_member and c.status = 'open')
  ) then
    perform app.fail('charge_not_found');
  end if;

  update public.gym_counters set next_receipt = next_receipt + 1 where gym_id = p_gym
  returning next_receipt - 1 into v_receipt;

  insert into public.payments (gym_id, member_id, amount, method, received_at, branch_id, receipt_number,
    reference, notes, idempotency_key, created_by)
  values (p_gym, p_member, p_amount, p_method, v_at, p_branch, v_receipt,
    nullif(btrim(p_reference), ''), nullif(btrim(p_notes), ''), p_idempotency_key, auth.uid())
  returning id into v_id;

  v_alloc := app.allocate_payment(v_id, p_charge_ids);
  return query select v_id, v_receipt, v_alloc::numeric(12, 2), (p_amount - v_alloc)::numeric(12, 2);
end $$;

create or replace function public.void_payment(p_gym uuid, p_payment uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.payments;
begin
  perform app.require_role(p_gym, app.roles_manage());
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then perform app.fail('reason_required'); end if;
  select * into v from public.payments where id = p_payment and gym_id = p_gym;
  if not found then perform app.fail('payment_not_found'); end if;
  perform app.lock_member(p_gym, v.member_id);
  if v.status = 'voided' then perform app.fail('payment_already_voided'); end if;
  update public.payments set status = 'voided', voided_at = now(), voided_by = auth.uid(), void_reason = btrim(p_reason)
  where id = p_payment;
end $$;

create or replace function public.apply_member_credit(p_gym uuid, p_member uuid) returns numeric
language plpgsql security definer set search_path = '' as $$
begin
  perform app.require_role(p_gym, app.roles_front());
  perform app.lock_member(p_gym, p_member);
  return app.apply_credit(p_gym, p_member);
end $$;

-- Conciliación: marca pagos como verificados contra el banco / Mercado Pago / caja.
create or replace function public.reconcile_payments(p_gym uuid, p_payment_ids uuid[], p_reference text)
returns integer
language plpgsql security definer set search_path = '' as $$
declare v_count int;
begin
  perform app.require_role(p_gym, app.roles_money());
  if char_length(btrim(coalesce(p_reference, ''))) < 2 then perform app.fail('reference_required'); end if;
  update public.payments set reconciled_at = now(), reconciled_by = auth.uid(), reconciliation_ref = btrim(p_reference)
  where gym_id = p_gym and id = any (p_payment_ids) and status = 'confirmed' and reconciled_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end $$;

-- ---------- Control de acceso ----------
-- Emite una credencial QR nueva (revoca la anterior). Devuelve el token UNA sola vez.
create or replace function public.issue_member_qr(p_gym uuid, p_member uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_token text;
begin
  perform app.require_role(p_gym, app.roles_front());
  perform app.lock_member(p_gym, p_member);
  update public.member_credentials set active = false, revoked_at = now()
  where gym_id = p_gym and member_id = p_member and active;
  -- 244 bits de aleatoriedad (dos UUID v4 generados con el RNG fuerte de Postgres).
  v_token := 'gq1.' || replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into public.member_credentials (gym_id, member_id, token_hash, created_by)
  values (p_gym, p_member, sha256(convert_to(v_token, 'UTF8')), auth.uid());
  return v_token;
end $$;

create or replace function app.access_response(p_event public.access_events) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'event_id', p_event.id,
    'result', p_event.result,
    'reason', p_event.reason,
    'member_id', p_event.member_id,
    'member_name', (select full_name from public.members where id = p_event.member_id),
    'membership_id', p_event.membership_id,
    'membership_name', (select product_name from public.memberships where id = p_event.membership_id),
    'visits_remaining', (select visits_total - visits_used from public.memberships where id = p_event.membership_id),
    'valid_until', (select end_date from public.memberships where id = p_event.membership_id),
    'consumed_visit', p_event.consumed_visit,
    'occurred_at', p_event.occurred_at)
$$;

-- Registra un ingreso. Valida todo y deja SIEMPRE un evento (aceptado o rechazado con motivo).
-- Un pase por cantidad de ingresos descuenta un ingreso sólo si el acceso es válido.
create or replace function public.check_in(
  p_gym uuid, p_branch uuid, p_idempotency_key uuid,
  p_member uuid default null, p_qr_token text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_staff public.staff_memberships := app.require_role(p_gym, app.roles_front());
  v_gym public.gyms;
  v_event public.access_events;
  v_member public.members;
  v_method public.access_method := case when p_qr_token is not null then 'qr' else 'manual' end;
  v_member_id uuid := p_member;
  v_local timestamp;
  v_today date;
  v_time time;
  v_dow smallint;
  v_reason text;
  v_ms public.memberships;
  v_consume boolean := false;
begin
  if p_idempotency_key is null then perform app.fail('idempotency_key_required'); end if;
  select * into v_gym from public.gyms where id = p_gym;
  if not exists (select 1 from public.branches where id = p_branch and gym_id = p_gym and active) then
    perform app.fail('branch_not_found');
  end if;
  if v_staff.branch_id is not null and v_staff.branch_id <> p_branch then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if (p_member is null) = (p_qr_token is null) then perform app.fail('member_or_token_required'); end if;

  -- Reintento de la misma lectura: devuelve el resultado original sin volver a consumir.
  select * into v_event from public.access_events where gym_id = p_gym and idempotency_key = p_idempotency_key;
  if found then return app.access_response(v_event); end if;

  if p_qr_token is not null then
    select c.member_id into v_member_id from public.member_credentials c
    where c.gym_id = p_gym and c.active and c.token_hash = sha256(convert_to(p_qr_token, 'UTF8'));
    if v_member_id is null then
      insert into public.access_events (gym_id, branch_id, method, result, reason, recorded_by, idempotency_key)
      values (p_gym, p_branch, 'qr', 'denied', 'invalid_credential', auth.uid(), p_idempotency_key)
      returning * into v_event;
      return app.access_response(v_event);
    end if;
  end if;

  v_member := app.lock_member(p_gym, v_member_id); -- serializa ingresos simultáneos del mismo socio
  v_local := now() at time zone v_gym.timezone;
  v_today := v_local::date;
  v_time := v_local::time;
  v_dow := extract(dow from v_local)::smallint;

  if v_member.status <> 'active' then
    v_reason := 'member_inactive';
  elsif v_gym.duplicate_entry_minutes > 0 and exists (
    select 1 from public.access_events e
    where e.gym_id = p_gym and e.member_id = v_member.id and e.result = 'granted' and e.direction = 'in'
      and e.occurred_at > now() - make_interval(mins => v_gym.duplicate_entry_minutes)
  ) then
    v_reason := 'duplicate_entry';
  end if;

  if v_reason is null then
    -- Membresía elegible: vigente, sucursal, día, horario, ingresos y tope diario.
    -- Se prefieren las de tiempo (no consumen) y luego la que vence antes.
    select ms.* into v_ms from public.memberships ms
    where ms.gym_id = p_gym and ms.member_id = v_member.id and ms.status = 'active'
      and v_today between ms.start_date and ms.end_date
      and (ms.allowed_branch_ids is null or p_branch = any (ms.allowed_branch_ids))
      and (ms.allowed_weekdays is null or v_dow = any (ms.allowed_weekdays))
      and (ms.access_start is null or v_time between ms.access_start and ms.access_end)
      and (ms.visits_total is null or ms.visits_used < ms.visits_total)
      and (ms.max_visits_per_day is null or ms.max_visits_per_day > (
        select count(*) from public.access_events e
        where e.membership_id = ms.id and e.result = 'granted' and e.direction = 'in'
          and (e.occurred_at at time zone v_gym.timezone)::date = v_today))
    order by (ms.visits_total is not null), ms.end_date
    limit 1;

    if v_ms.id is null then
      -- Motivo preciso del rechazo, del más general al más específico.
      v_reason := case
        when not exists (select 1 from public.memberships ms where ms.member_id = v_member.id and ms.status = 'active')
          then 'no_membership'
        when not exists (select 1 from public.memberships ms where ms.member_id = v_member.id and ms.status = 'active'
                         and v_today between ms.start_date and ms.end_date)
          then case when exists (select 1 from public.memberships ms where ms.member_id = v_member.id
                                 and ms.status = 'active' and ms.start_date > v_today)
                    then 'membership_not_started' else 'membership_expired' end
        when not exists (select 1 from public.memberships ms where ms.member_id = v_member.id and ms.status = 'active'
                         and v_today between ms.start_date and ms.end_date
                         and (ms.allowed_branch_ids is null or p_branch = any (ms.allowed_branch_ids)))
          then 'branch_not_allowed'
        when not exists (select 1 from public.memberships ms where ms.member_id = v_member.id and ms.status = 'active'
                         and v_today between ms.start_date and ms.end_date
                         and (ms.allowed_branch_ids is null or p_branch = any (ms.allowed_branch_ids))
                         and (ms.allowed_weekdays is null or v_dow = any (ms.allowed_weekdays))
                         and (ms.access_start is null or v_time between ms.access_start and ms.access_end))
          then 'outside_schedule'
        when not exists (select 1 from public.memberships ms where ms.member_id = v_member.id and ms.status = 'active'
                         and v_today between ms.start_date and ms.end_date
                         and (ms.visits_total is null or ms.visits_used < ms.visits_total))
          then 'no_visits_left'
        else 'daily_limit_reached'
      end;
    end if;
  end if;

  if v_reason is null and v_gym.debt_policy = 'block_overdue' and exists (
    select 1 from public.charges c
    where c.gym_id = p_gym and c.member_id = v_member.id and c.status = 'open'
      and c.due_date < v_today - v_gym.debt_grace_days and app.charge_balance(c.id) > 0
  ) then
    v_reason := 'overdue_debt';
  end if;

  if v_reason is null then
    if v_ms.visits_total is not null then
      update public.memberships set visits_used = visits_used + 1
      where id = v_ms.id and visits_used < visits_total;
      v_consume := found;
      if not v_consume then v_reason := 'no_visits_left'; end if;
    end if;
  end if;

  insert into public.access_events (gym_id, branch_id, member_id, membership_id, direction, method, result,
    reason, consumed_visit, recorded_by, idempotency_key)
  values (p_gym, p_branch, v_member.id, case when v_reason is null then v_ms.id end, 'in', v_method,
    case when v_reason is null then 'granted' else 'denied' end::public.access_result,
    coalesce(v_reason, 'ok'), v_consume, auth.uid(), p_idempotency_key)
  returning * into v_event;
  return app.access_response(v_event);
end $$;

create or replace function public.check_out(p_gym uuid, p_branch uuid, p_member uuid, p_idempotency_key uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_staff public.staff_memberships := app.require_role(p_gym, app.roles_front());
  v_event public.access_events;
begin
  if p_idempotency_key is null then perform app.fail('idempotency_key_required'); end if;
  if not exists (select 1 from public.branches where id = p_branch and gym_id = p_gym) then perform app.fail('branch_not_found'); end if;
  if v_staff.branch_id is not null and v_staff.branch_id <> p_branch then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into v_event from public.access_events where gym_id = p_gym and idempotency_key = p_idempotency_key;
  if found then return app.access_response(v_event); end if;
  perform app.lock_member(p_gym, p_member);
  insert into public.access_events (gym_id, branch_id, member_id, direction, result, reason, recorded_by, idempotency_key)
  values (p_gym, p_branch, p_member, 'out', 'granted', 'ok', auth.uid(), p_idempotency_key)
  returning * into v_event;
  return app.access_response(v_event);
end $$;

-- ---------- Permisos de ejecución ----------
revoke all on all functions in schema public from public, anon, authenticated;
revoke all on function app.gym_today(uuid), app.term_end(date, public.duration_unit, int), app.fail(text),
  app.lock_member(uuid, uuid), app.charge_balance(uuid), app.allocate_payment(uuid, uuid[]),
  app.apply_credit(uuid, uuid), app.renew_memberships_internal(uuid, date), app.access_response(public.access_events),
  app.create_membership_term(uuid, uuid, public.products, date, boolean, uuid, uuid)
  from public, anon, authenticated;

grant execute on function
  public.create_gym(text, text, text),
  public.set_staff(uuid, text, public.staff_role, uuid, boolean),
  public.sell_membership(uuid, uuid, uuid, uuid, date, boolean, numeric, text),
  public.cancel_membership(uuid, uuid, text),
  public.renew_memberships(uuid, date),
  public.create_charge(uuid, uuid, text, numeric, date, uuid),
  public.add_charge_adjustment(uuid, uuid, public.adjustment_kind, numeric, text),
  public.void_charge(uuid, uuid, text),
  public.register_payment(uuid, uuid, numeric, public.payment_method, uuid, timestamptz, uuid, text, text, uuid[]),
  public.void_payment(uuid, uuid, text),
  public.apply_member_credit(uuid, uuid),
  public.reconcile_payments(uuid, uuid[], text),
  public.issue_member_qr(uuid, uuid),
  public.check_in(uuid, uuid, uuid, uuid, text),
  public.check_out(uuid, uuid, uuid, uuid)
to authenticated;
