-- 0400 · Importación de los datos de la versión 1 (tablas legacy_*).
--
-- No se ejecuta sola: necesita saber quién es el dueño. Desde el SQL Editor de Supabase:
--
--   select app.import_legacy_data('dueno@ejemplo.com', 'mi-gimnasio');
--
-- Qué hace (todo en una transacción; si algo falla no queda nada a medias):
--  * crea el gimnasio con la configuración de legacy_settings y al usuario como owner;
--  * cada plan del JSON pasa a ser un producto mensual con renovación automática;
--  * cada socio pasa a members (external_ref = id viejo);
--  * cada pago viejo (socio + mes) se convierte en: membresía de ese mes + obligación + pago
--    confirmado + imputación. El historial se conserva completo;
--  * para el mes p_open_period, los socios activos sin pago quedan con su obligación pendiente,
--    igual que los mostraba la versión 1.
-- Sólo puede ejecutarla el dueño de la base (postgres): no está expuesta a la API.

create or replace function app.import_legacy_data(
  p_owner_email text, p_slug text, p_open_period text default to_char(current_date, 'YYYY-MM')
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid;
  v_gym uuid;
  v_settings jsonb;
  v_plan jsonb;
  v_product public.products;
  v_default_product uuid;
  v_ms uuid;
  v_charge uuid;
  v_pay uuid;
  v_receipt bigint := 0;
  v_start date;
  v_open_start date := to_date(p_open_period || '-01', 'YYYY-MM-DD');
  r record;
begin
  if to_regclass('public.legacy_members') is null then perform app.fail('legacy_tables_not_found'); end if;
  select id into v_owner from auth.users where lower(email) = lower(btrim(p_owner_email));
  if v_owner is null then perform app.fail('user_not_found'); end if;

  if to_regclass('public.legacy_settings') is not null then
    execute 'select data from public.legacy_settings where id = 1' into v_settings;
  end if;
  v_settings := coalesce(v_settings, '{}'::jsonb);

  insert into public.gyms (name, slug, due_day, transfer_alias, whatsapp_country_code)
  values (
    coalesce(nullif(btrim(v_settings ->> 'businessName'), ''), 'Mi Gimnasio'),
    lower(btrim(p_slug)),
    least(28, greatest(1, coalesce((v_settings ->> 'dueDay')::int, 10))),
    nullif(btrim(v_settings ->> 'alias'), ''),
    coalesce(nullif(regexp_replace(coalesce(v_settings ->> 'countryCode', ''), '\D', '', 'g'), ''), '549')
  ) returning id into v_gym;
  insert into public.gym_counters (gym_id) values (v_gym);
  insert into public.staff_memberships (gym_id, user_id, role) values (v_gym, v_owner, 'owner');
  insert into public.branches (gym_id, name) values (v_gym, 'Sede principal');

  create temporary table _plan_map (legacy_id text primary key, product_id uuid) on commit drop;
  create temporary table _member_map (legacy_id uuid primary key, member_id uuid, legacy_plan text) on commit drop;

  for v_plan in select * from jsonb_array_elements(coalesce(v_settings -> 'plans', '[]'::jsonb)) loop
    v_product.id := null;
    insert into public.products (gym_id, name, kind, price, duration_unit, duration_count, auto_renew_default)
    values (v_gym, left(coalesce(nullif(btrim(v_plan ->> 'name'), ''), 'Plan ' || (v_plan ->> 'id')), 80),
            'membership', greatest(coalesce((v_plan ->> 'price')::numeric, 0), 0), 'month', 1, true)
    on conflict (gym_id, name) do nothing
    returning id into v_product.id;
    if v_product.id is null then -- dos planes con el mismo nombre: se unifican
      select id into v_product.id from public.products
      where gym_id = v_gym and name = left(coalesce(nullif(btrim(v_plan ->> 'name'), ''), 'Plan ' || (v_plan ->> 'id')), 80);
    end if;
    insert into _plan_map values (v_plan ->> 'id', v_product.id) on conflict do nothing;
  end loop;

  -- Producto de respaldo para socios sin plan o con un plan que ya no existe.
  insert into public.products (gym_id, name, kind, price, duration_unit, duration_count, active)
  values (v_gym, 'Plan importado (sin plan)', 'membership', 0, 'month', 1, false)
  returning id into v_default_product;

  for r in execute 'select id, name, phone, plan_id, since, notes, active from public.legacy_members' loop
    insert into public.members (gym_id, full_name, phone, notes, status, member_since, external_ref)
    values (v_gym, left(btrim(r.name), 120), left(nullif(btrim(r.phone), ''), 30), left(nullif(btrim(r.notes), ''), 1000),
            case when r.active then 'active' else 'inactive' end::public.member_status,
            coalesce(r.since, current_date), 'v1:' || r.id::text)
    returning id into v_ms;
    insert into _member_map values (r.id, v_ms, r.plan_id);
  end loop;

  -- Pagos: un período mensual por pago, con su obligación saldada.
  if to_regclass('public.legacy_payments') is not null then
    for r in execute 'select p.member_id, p.period, p.amount, p.method, p.paid_on, p.created_at
                      from public.legacy_payments p order by p.period, p.created_at' loop
      select * into v_product from public.products
      where id = coalesce((select pm.product_id from _member_map mm join _plan_map pm on pm.legacy_id = mm.legacy_plan
                           where mm.legacy_id = r.member_id), v_default_product);
      v_start := to_date(r.period || '-01', 'YYYY-MM-DD');
      insert into public.memberships (gym_id, member_id, product_id, product_name, kind, price, start_date, end_date, auto_renew)
      values (v_gym, (select member_id from _member_map where legacy_id = r.member_id), v_product.id, v_product.name,
              'membership', r.amount, v_start, app.term_end(v_start, 'month', 1), false)
      returning id into v_ms;
      insert into public.charges (gym_id, member_id, membership_id, description, period, amount, due_date)
      values (v_gym, (select member_id from _member_map where legacy_id = r.member_id), v_ms,
              v_product.name || ' · ' || r.period, r.period, r.amount, r.paid_on)
      returning id into v_charge;
      v_receipt := v_receipt + 1;
      insert into public.payments (gym_id, member_id, amount, method, received_at, receipt_number, notes, idempotency_key, created_at)
      values (v_gym, (select member_id from _member_map where legacy_id = r.member_id), r.amount,
              case lower(r.method)
                when 'efectivo' then 'cash' when 'transferencia' then 'transfer' when 'mercado pago' then 'mercado_pago'
                when 'tarjeta' then 'debit_card' else 'other' end::public.payment_method,
              r.paid_on::timestamp at time zone 'America/Argentina/Buenos_Aires', v_receipt,
              'Importado de la versión 1 (' || r.method || ')', gen_random_uuid(), r.created_at)
      returning id into v_pay;
      insert into public.payment_allocations (gym_id, payment_id, charge_id, amount) values (v_gym, v_pay, v_charge, r.amount);
    end loop;
  end if;
  update public.gym_counters set next_receipt = v_receipt + 1 where gym_id = v_gym;

  -- Mes abierto: socios activos que no pagaron quedan debiendo, con renovación automática hacia adelante.
  for r in
    select mm.member_id, coalesce(pm.product_id, v_default_product) as product_id
    from _member_map mm
    join public.members m on m.id = mm.member_id and m.status = 'active' and m.member_since <= app.term_end(v_open_start, 'month', 1)
    left join _plan_map pm on pm.legacy_id = mm.legacy_plan
    where not exists (select 1 from public.memberships ms where ms.member_id = mm.member_id and ms.start_date = v_open_start)
  loop
    select * into v_product from public.products where id = r.product_id;
    perform app.create_membership_term(v_gym, r.member_id, v_product, v_open_start, v_product.active, null, null);
  end loop;

  -- Sólo el período más reciente de cada socio activo (desde el mes abierto) se renueva solo.
  update public.memberships set auto_renew = true
  where id in (
    select distinct on (ms.member_id) ms.id from public.memberships ms
    join public.members m on m.id = ms.member_id and m.status = 'active'
    where ms.gym_id = v_gym and ms.status = 'active'
    order by ms.member_id, ms.start_date desc
  ) and start_date >= v_open_start and product_id <> v_default_product;

  return v_gym;
end $$;

revoke all on function app.import_legacy_data(text, text, text) from public, anon, authenticated;
