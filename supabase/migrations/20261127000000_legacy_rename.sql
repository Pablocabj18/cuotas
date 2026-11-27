-- 0000 · Aparta las tablas de la versión 1 (single-tenant) para que no choquen con el esquema nuevo.
-- Si la base es nueva no hace nada. Si tiene el esquema v1, renombra las tablas a legacy_*
-- y les quita todo acceso desde la API. Los datos se importan después con app.import_legacy_data().

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'members' and column_name = 'plan_id' and data_type = 'text'
  ) then
    drop policy if exists "members: sólo admin" on public.members;
    alter table public.members rename to legacy_members;

    if to_regclass('public.payments') is not null then
      drop policy if exists "payments: sólo admin" on public.payments;
      alter table public.payments rename to legacy_payments;
      alter index if exists public.payments_period_idx rename to legacy_payments_period_idx;
    end if;

    if to_regclass('public.settings') is not null then
      drop policy if exists "settings: sólo admin" on public.settings;
      alter table public.settings rename to legacy_settings;
    end if;
  end if;
end $$;

do $$
declare t text;
begin
  foreach t in array array['legacy_members', 'legacy_payments', 'legacy_settings'] loop
    if to_regclass('public.' || t) is not null then
      execute format('alter table public.%I enable row level security', t);
      -- Sin políticas y sin permisos: invisibles para anon y authenticated.
      execute format('revoke all on public.%I from anon, authenticated', t);
    end if;
  end loop;
end $$;
