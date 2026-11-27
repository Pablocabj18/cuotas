-- 0200 · Seguridad multi-tenant: roles, RLS, permisos por columna, auditoría e inmutabilidad.
--
-- Reglas:
--  * Estar autenticado NO alcanza: cada fila se filtra por pertenencia activa al gimnasio y por rol.
--  * anon no tiene acceso a nada.
--  * Las tablas financieras y de acceso son de SOLO LECTURA vía API. Se escriben únicamente con
--    las funciones RPC (security definer) de la migración 0300, que validan rol, tenant y montos
--    dentro de una transacción.
--  * Supabase otorga por defecto ALL sobre tablas/funciones nuevas a anon y authenticated:
--    acá se revoca todo y se otorga lo mínimo, columna por columna donde corresponde.

-- ---------- Helpers de autorización ----------
-- Rol del usuario actual en un gimnasio (null si no es empleado activo).
create or replace function app.staff_role(p_gym uuid)
returns public.staff_role
language sql stable security definer set search_path = '' as $$
  select s.role from public.staff_memberships s
  where s.gym_id = p_gym and s.user_id = auth.uid() and s.active
$$;

-- Gimnasios donde el usuario actual tiene alguno de los roles. Se usa en políticas como
-- `gym_id in (select app.gyms_with_role(...))`, que Postgres evalúa una vez por consulta.
create or replace function app.gyms_with_role(p_roles public.staff_role[])
returns setof uuid
language sql stable security definer set search_path = '' as $$
  select s.gym_id from public.staff_memberships s
  where s.user_id = auth.uid() and s.active and s.role = any (p_roles)
$$;

-- Corta la ejecución si el usuario actual no tiene alguno de los roles. Devuelve su membresía.
create or replace function app.require_role(p_gym uuid, p_roles public.staff_role[])
returns public.staff_memberships
language plpgsql stable security definer set search_path = '' as $$
declare v public.staff_memberships;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  select * into v from public.staff_memberships s
  where s.gym_id = p_gym and s.user_id = auth.uid() and s.active and s.role = any (p_roles);
  if not found then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return v;
end $$;

-- Grupos de roles (una sola definición para políticas y RPC).
create or replace function app.roles_all() returns public.staff_role[] language sql immutable as
$$ select array['owner', 'admin', 'cashier', 'receptionist', 'trainer']::public.staff_role[] $$;
create or replace function app.roles_manage() returns public.staff_role[] language sql immutable as
$$ select array['owner', 'admin']::public.staff_role[] $$;
create or replace function app.roles_front() returns public.staff_role[] language sql immutable as
$$ select array['owner', 'admin', 'cashier', 'receptionist']::public.staff_role[] $$;
create or replace function app.roles_money() returns public.staff_role[] language sql immutable as
$$ select array['owner', 'admin', 'cashier']::public.staff_role[] $$;

-- ---------- Permisos base ----------
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema app from public, anon, authenticated;
grant usage on schema app to authenticated;
grant execute on function app.staff_role(uuid), app.gyms_with_role(public.staff_role[]),
  app.roles_all(), app.roles_manage(), app.roles_front(), app.roles_money() to authenticated;

-- ---------- RLS en todas las tablas ----------
alter table public.gyms enable row level security;
alter table public.gym_counters enable row level security;
alter table public.branches enable row level security;
alter table public.staff_memberships enable row level security;
alter table public.members enable row level security;
alter table public.products enable row level security;
alter table public.product_branches enable row level security;
alter table public.memberships enable row level security;
alter table public.charges enable row level security;
alter table public.charge_adjustments enable row level security;
alter table public.payments enable row level security;
alter table public.payment_allocations enable row level security;
alter table public.member_credentials enable row level security;
alter table public.access_events enable row level security;
alter table public.audit_log enable row level security;

-- gyms: lo ve cualquier empleado; la configuración la cambian owner/admin. Alta sólo por create_gym().
create policy gyms_select on public.gyms for select to authenticated
  using (id in (select app.gyms_with_role(app.roles_all())));
create policy gyms_update on public.gyms for update to authenticated
  using (id in (select app.gyms_with_role(app.roles_manage())))
  with check (id in (select app.gyms_with_role(app.roles_manage())));
grant select on public.gyms to authenticated;
grant update (name, timezone, due_day, transfer_alias, whatsapp_country_code,
  debt_policy, debt_grace_days, duplicate_entry_minutes) on public.gyms to authenticated;

-- gym_counters: sin acceso por API (sólo RPC).

-- branches
create policy branches_select on public.branches for select to authenticated
  using (gym_id in (select app.gyms_with_role(app.roles_all())));
create policy branches_insert on public.branches for insert to authenticated
  with check (gym_id in (select app.gyms_with_role(app.roles_manage())));
create policy branches_update on public.branches for update to authenticated
  using (gym_id in (select app.gyms_with_role(app.roles_manage())))
  with check (gym_id in (select app.gyms_with_role(app.roles_manage())));
grant select on public.branches to authenticated;
grant insert (gym_id, name, address, active) on public.branches to authenticated;
grant update (name, address, active) on public.branches to authenticated;

-- staff_memberships: lectura para el equipo; altas y cambios sólo con set_staff().
create policy staff_select on public.staff_memberships for select to authenticated
  using (gym_id in (select app.gyms_with_role(app.roles_all())));
grant select on public.staff_memberships to authenticated;

-- members: el equipo de recepción y administración da de alta y edita. Nunca se borran (baja lógica).
create policy members_select on public.members for select to authenticated
  using (gym_id in (select app.gyms_with_role(app.roles_all())));
create policy members_insert on public.members for insert to authenticated
  with check (gym_id in (select app.gyms_with_role(app.roles_front())));
create policy members_update on public.members for update to authenticated
  using (gym_id in (select app.gyms_with_role(app.roles_front())))
  with check (gym_id in (select app.gyms_with_role(app.roles_front())));
grant select on public.members to authenticated;
grant insert (gym_id, full_name, document_id, email, phone, birth_date, emergency_contact, notes,
  status, home_branch_id, member_since, external_ref) on public.members to authenticated;
grant update (full_name, document_id, email, phone, birth_date, emergency_contact, notes,
  status, home_branch_id, member_since, external_ref) on public.members to authenticated;

-- products / product_branches: catálogo, lo administran owner/admin.
create policy products_select on public.products for select to authenticated
  using (gym_id in (select app.gyms_with_role(app.roles_all())));
create policy products_insert on public.products for insert to authenticated
  with check (gym_id in (select app.gyms_with_role(app.roles_manage())));
create policy products_update on public.products for update to authenticated
  using (gym_id in (select app.gyms_with_role(app.roles_manage())))
  with check (gym_id in (select app.gyms_with_role(app.roles_manage())));
grant select on public.products to authenticated;
grant insert (gym_id, name, description, kind, price, duration_unit, duration_count, visits_included,
  max_visits_per_day, allowed_weekdays, access_start, access_end, auto_renew_default, active)
  on public.products to authenticated;
grant update (name, description, price, duration_unit, duration_count, visits_included,
  max_visits_per_day, allowed_weekdays, access_start, access_end, auto_renew_default, active)
  on public.products to authenticated;

create policy product_branches_select on public.product_branches for select to authenticated
  using (gym_id in (select app.gyms_with_role(app.roles_all())));
create policy product_branches_insert on public.product_branches for insert to authenticated
  with check (gym_id in (select app.gyms_with_role(app.roles_manage())));
create policy product_branches_delete on public.product_branches for delete to authenticated
  using (gym_id in (select app.gyms_with_role(app.roles_manage())));
grant select, insert, delete on public.product_branches to authenticated;

-- Membresías, obligaciones, pagos: lectura para recepción/caja/administración, escritura sólo RPC.
-- Los profesores (trainer) no ven información financiera.
create policy memberships_select on public.memberships for select to authenticated
  using (gym_id in (select app.gyms_with_role(app.roles_all())));
create policy charges_select on public.charges for select to authenticated
  using (gym_id in (select app.gyms_with_role(app.roles_front())));
create policy charge_adjustments_select on public.charge_adjustments for select to authenticated
  using (gym_id in (select app.gyms_with_role(app.roles_front())));
create policy payments_select on public.payments for select to authenticated
  using (gym_id in (select app.gyms_with_role(app.roles_front())));
create policy payment_allocations_select on public.payment_allocations for select to authenticated
  using (gym_id in (select app.gyms_with_role(app.roles_front())));
grant select on public.memberships, public.charges, public.charge_adjustments,
  public.payments, public.payment_allocations to authenticated;

-- Credenciales: se ve que existen, nunca el hash.
create policy member_credentials_select on public.member_credentials for select to authenticated
  using (gym_id in (select app.gyms_with_role(app.roles_front())));
grant select (id, gym_id, member_id, active, created_by, created_at, revoked_at)
  on public.member_credentials to authenticated;

create policy access_events_select on public.access_events for select to authenticated
  using (gym_id in (select app.gyms_with_role(app.roles_all())));
grant select on public.access_events to authenticated;

-- Auditoría: sólo owner/admin la leen. Nadie la modifica.
create policy audit_log_select on public.audit_log for select to authenticated
  using (gym_id in (select app.gyms_with_role(app.roles_manage())));
grant select on public.audit_log to authenticated;

-- Vistas
grant select on public.charge_balances, public.payment_balances, public.member_balances to authenticated;

-- ---------- updated_at ----------
create or replace function app.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;

create trigger gyms_touch before update on public.gyms for each row execute function app.touch_updated_at();
create trigger members_touch before update on public.members for each row execute function app.touch_updated_at();

-- ---------- Auditoría automática ----------
create or replace function app.audit_row() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_old jsonb;
  v_new jsonb;
  v_gym uuid;
begin
  if tg_op in ('UPDATE', 'DELETE') then v_old := to_jsonb(old) - 'token_hash'; end if;
  if tg_op in ('INSERT', 'UPDATE') then v_new := to_jsonb(new) - 'token_hash'; end if;
  if tg_table_name = 'gyms' then
    v_gym := coalesce(v_new ->> 'id', v_old ->> 'id')::uuid;
  else
    v_gym := coalesce(v_new ->> 'gym_id', v_old ->> 'gym_id')::uuid;
  end if;
  insert into public.audit_log (gym_id, actor_id, action, table_name, record_id, old_data, new_data)
  values (v_gym, auth.uid(), lower(tg_op), tg_table_name,
          coalesce(v_new ->> 'id', v_old ->> 'id')::uuid, v_old, v_new);
  return coalesce(new, old);
end $$;

do $$
declare t text;
begin
  foreach t in array array['gyms', 'branches', 'staff_memberships', 'members', 'products', 'product_branches',
    'memberships', 'charges', 'charge_adjustments', 'payments', 'payment_allocations', 'member_credentials'] loop
    execute format('create trigger %I after insert or update or delete on public.%I
      for each row execute function app.audit_row()', t || '_audit', t);
  end loop;
end $$;

-- ---------- Inmutabilidad del historial ----------
-- Ni siquiera las funciones internas pueden borrar historia financiera o reescribir montos.
create or replace function app.forbid_change() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'immutable_record: % on % is not allowed', lower(tg_op), tg_table_name using errcode = '42501';
end $$;

create trigger audit_log_immutable before update or delete on public.audit_log
  for each row execute function app.forbid_change();
create trigger payments_no_delete before delete on public.payments
  for each row execute function app.forbid_change();
create trigger allocations_immutable before update or delete on public.payment_allocations
  for each row execute function app.forbid_change();
create trigger adjustments_immutable before update or delete on public.charge_adjustments
  for each row execute function app.forbid_change();
create trigger charges_no_delete before delete on public.charges
  for each row execute function app.forbid_change();
create trigger access_events_immutable before update or delete on public.access_events
  for each row execute function app.forbid_change();
create trigger members_no_delete before delete on public.members
  for each row execute function app.forbid_change();

-- Pagos: sólo se permite anular (una vez) y conciliar. El monto, socio, medio y fecha no cambian.
create or replace function app.guard_payment_update() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_mutable text[] := array['status', 'voided_at', 'voided_by', 'void_reason',
                            'reconciled_at', 'reconciled_by', 'reconciliation_ref'];
begin
  if (to_jsonb(new) - v_mutable) is distinct from (to_jsonb(old) - v_mutable) then
    raise exception 'immutable_record: payment fields cannot change' using errcode = '42501';
  end if;
  if old.status = 'voided' and (to_jsonb(new) is distinct from to_jsonb(old)) then
    raise exception 'immutable_record: voided payment cannot change' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger payments_guard before update on public.payments
  for each row execute function app.guard_payment_update();

-- Obligaciones: sólo se puede anular. Monto, socio y vencimiento no cambian.
create or replace function app.guard_charge_update() returns trigger
language plpgsql set search_path = '' as $$
declare v_mutable text[] := array['status', 'voided_at', 'voided_by', 'void_reason'];
begin
  if (to_jsonb(new) - v_mutable) is distinct from (to_jsonb(old) - v_mutable) or old.status = 'void' then
    raise exception 'immutable_record: charge can only be voided once' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger charges_guard before update on public.charges
  for each row execute function app.guard_charge_update();

-- Membresías: los datos contratados (precio, fechas, producto) no se reescriben.
create or replace function app.guard_membership_update() returns trigger
language plpgsql set search_path = '' as $$
declare v_mutable text[] := array['visits_used', 'auto_renew', 'status', 'cancelled_at', 'cancelled_by', 'cancel_reason'];
begin
  if (to_jsonb(new) - v_mutable) is distinct from (to_jsonb(old) - v_mutable) then
    raise exception 'immutable_record: membership terms cannot change' using errcode = '42501';
  end if;
  if old.status = 'cancelled' and new.status <> 'cancelled' then
    raise exception 'immutable_record: cancelled membership cannot be reactivated' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger memberships_guard before update on public.memberships
  for each row execute function app.guard_membership_update();
