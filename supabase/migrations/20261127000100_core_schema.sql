-- 0100 · Modelo de datos multi-tenant.
--
-- Principios:
--  * Todo dato de negocio lleva gym_id (el tenant).
--  * Las claves foráneas entre tablas de negocio son COMPUESTAS (gym_id, id): la base impide
--    asociar el pago de un gimnasio al socio de otro aunque alguien manipule los identificadores.
--  * Se separan los conceptos: producto (plan comercial) → membresía (lo contratado, con foto del
--    precio) → obligación de pago (charge) ← imputaciones ← pago (dinero recibido) ; acceso.
--  * Dinero en numeric(12,2), nunca float.

create schema if not exists app;

-- ---------- Tipos ----------
create type public.staff_role as enum ('owner', 'admin', 'cashier', 'receptionist', 'trainer');
create type public.member_status as enum ('active', 'inactive');
create type public.product_kind as enum ('membership', 'day_pass', 'week_pass', 'visit_pack', 'custom');
create type public.duration_unit as enum ('day', 'week', 'month', 'year');
create type public.membership_status as enum ('active', 'cancelled');
create type public.charge_status as enum ('open', 'void');
create type public.payment_method as enum ('cash', 'transfer', 'mercado_pago', 'debit_card', 'credit_card', 'other');
create type public.payment_status as enum ('confirmed', 'voided');
create type public.adjustment_kind as enum ('surcharge', 'discount');
create type public.access_result as enum ('granted', 'denied');
create type public.access_direction as enum ('in', 'out');
create type public.access_method as enum ('manual', 'qr');
create type public.debt_policy as enum ('ignore', 'block_overdue');

-- ---------- Gimnasios (tenants) ----------
create table public.gyms (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 2 and 80),
  slug text not null unique check (char_length(slug) between 3 and 40 and slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  timezone text not null default 'America/Argentina/Buenos_Aires',
  currency char(3) not null default 'ARS',
  due_day smallint not null default 10 check (due_day between 1 and 28),
  transfer_alias text check (char_length(transfer_alias) <= 60),
  whatsapp_country_code text not null default '549' check (whatsapp_country_code ~ '^\d{1,4}$'),
  -- Reglas de acceso
  debt_policy public.debt_policy not null default 'ignore',
  debt_grace_days smallint not null default 0 check (debt_grace_days between 0 and 90),
  duplicate_entry_minutes smallint not null default 30 check (duplicate_entry_minutes between 0 and 1440),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Contador de comprobantes por gimnasio (numeración correlativa sin huecos).
create table public.gym_counters (
  gym_id uuid primary key references public.gyms (id) on delete cascade,
  next_receipt bigint not null default 1 check (next_receipt > 0)
);

create table public.branches (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references public.gyms (id) on delete restrict,
  name text not null check (char_length(btrim(name)) between 2 and 80),
  address text check (char_length(address) <= 200),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (gym_id, id),
  unique (gym_id, name)
);

-- Empleados y permisos. branch_id null = todas las sucursales.
create table public.staff_memberships (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references public.gyms (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.staff_role not null,
  branch_id uuid,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (gym_id, user_id),
  foreign key (gym_id, branch_id) references public.branches (gym_id, id)
);
create index staff_memberships_user_idx on public.staff_memberships (user_id) where active;

-- ---------- Socios ----------
create table public.members (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references public.gyms (id) on delete restrict,
  full_name text not null check (char_length(btrim(full_name)) between 2 and 120),
  document_id text check (char_length(document_id) between 3 and 20),
  email text check (char_length(email) <= 160 and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  phone text check (char_length(phone) <= 30),
  birth_date date check (birth_date > date '1900-01-01'),
  emergency_contact text check (char_length(emergency_contact) <= 160),
  notes text check (char_length(notes) <= 1000),
  status public.member_status not null default 'active',
  home_branch_id uuid,
  member_since date not null default current_date,
  external_ref text check (char_length(external_ref) <= 64),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (gym_id, id),
  unique (gym_id, document_id),
  foreign key (gym_id, home_branch_id) references public.branches (gym_id, id)
);
create index members_gym_name_idx on public.members (gym_id, lower(full_name));

-- ---------- Catálogo: planes comerciales y pases ----------
create table public.products (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null references public.gyms (id) on delete restrict,
  name text not null check (char_length(btrim(name)) between 2 and 80),
  description text check (char_length(description) <= 500),
  kind public.product_kind not null,
  price numeric(12, 2) not null check (price >= 0),
  duration_unit public.duration_unit not null,
  duration_count smallint not null check (duration_count between 1 and 36),
  visits_included integer check (visits_included between 1 and 1000),
  max_visits_per_day smallint check (max_visits_per_day between 1 and 10), -- null = sin límite diario
  allowed_weekdays smallint[] check (allowed_weekdays <@ array[0, 1, 2, 3, 4, 5, 6]::smallint[] and cardinality(allowed_weekdays) > 0),
  access_start time,
  access_end time,
  auto_renew_default boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (gym_id, id),
  unique (gym_id, name),
  check ((kind = 'visit_pack') = (visits_included is not null)),
  check (kind <> 'day_pass' or (duration_unit = 'day' and duration_count = 1)),
  check (kind <> 'week_pass' or (duration_unit = 'week' and duration_count = 1)),
  check ((access_start is null) = (access_end is null)),
  check (access_start is null or access_start < access_end)
);

-- Sucursales habilitadas por producto. Sin filas = todas.
create table public.product_branches (
  gym_id uuid not null,
  product_id uuid not null,
  branch_id uuid not null,
  primary key (product_id, branch_id),
  foreign key (gym_id, product_id) references public.products (gym_id, id) on delete cascade,
  foreign key (gym_id, branch_id) references public.branches (gym_id, id)
);

-- ---------- Membresías (lo que el socio contrató, con foto del producto) ----------
create table public.memberships (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null,
  member_id uuid not null,
  product_id uuid not null,
  product_name text not null,
  kind public.product_kind not null,
  price numeric(12, 2) not null check (price >= 0),
  start_date date not null,
  end_date date not null,
  visits_total integer check (visits_total > 0),
  visits_used integer not null default 0,
  max_visits_per_day smallint,
  allowed_weekdays smallint[],
  access_start time,
  access_end time,
  allowed_branch_ids uuid[],
  auto_renew boolean not null default false,
  status public.membership_status not null default 'active',
  renewed_from uuid unique,
  cancelled_at timestamptz,
  cancelled_by uuid,
  cancel_reason text check (char_length(cancel_reason) <= 300),
  idempotency_key uuid,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (gym_id, id),
  unique (gym_id, idempotency_key),
  foreign key (gym_id, member_id) references public.members (gym_id, id),
  foreign key (gym_id, product_id) references public.products (gym_id, id),
  foreign key (gym_id, renewed_from) references public.memberships (gym_id, id),
  check (end_date >= start_date),
  check (visits_used >= 0 and (visits_total is null or visits_used <= visits_total)),
  check ((status = 'cancelled') = (cancelled_at is not null))
);
create index memberships_member_idx on public.memberships (gym_id, member_id, end_date desc);

-- ---------- Obligaciones de pago (lo que se debe) ----------
create table public.charges (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null,
  member_id uuid not null,
  membership_id uuid,
  description text not null check (char_length(description) between 2 and 200),
  period text check (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  amount numeric(12, 2) not null check (amount > 0),
  due_date date not null,
  status public.charge_status not null default 'open',
  voided_at timestamptz,
  voided_by uuid,
  void_reason text check (char_length(void_reason) <= 300),
  idempotency_key uuid,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (gym_id, id),
  unique (gym_id, idempotency_key),
  foreign key (gym_id, member_id) references public.members (gym_id, id),
  foreign key (gym_id, membership_id) references public.memberships (gym_id, id),
  check ((status = 'void') = (voided_at is not null))
);
-- Una sola obligación vigente por período de membresía: evita cobrar dos veces lo mismo.
create unique index charges_one_open_per_membership on public.charges (membership_id)
  where membership_id is not null and status = 'open';
create index charges_member_idx on public.charges (gym_id, member_id, due_date);

-- Recargos y descuentos sobre una obligación (sólo se agregan, nunca se editan).
create table public.charge_adjustments (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null,
  charge_id uuid not null,
  kind public.adjustment_kind not null,
  amount numeric(12, 2) not null check (amount > 0),
  reason text not null check (char_length(btrim(reason)) between 3 and 200),
  created_by uuid,
  created_at timestamptz not null default now(),
  foreign key (gym_id, charge_id) references public.charges (gym_id, id)
);

-- ---------- Pagos (dinero recibido) ----------
create table public.payments (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null,
  member_id uuid not null,
  amount numeric(12, 2) not null check (amount > 0),
  method public.payment_method not null,
  received_at timestamptz not null default now(),
  branch_id uuid,
  receipt_number bigint not null,
  reference text check (char_length(reference) <= 100),
  notes text check (char_length(notes) <= 500),
  status public.payment_status not null default 'confirmed',
  voided_at timestamptz,
  voided_by uuid,
  void_reason text check (char_length(void_reason) <= 300),
  reconciled_at timestamptz,
  reconciled_by uuid,
  reconciliation_ref text check (char_length(reconciliation_ref) <= 100),
  idempotency_key uuid not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (gym_id, id),
  unique (gym_id, receipt_number),
  unique (gym_id, idempotency_key),
  foreign key (gym_id, member_id) references public.members (gym_id, id),
  foreign key (gym_id, branch_id) references public.branches (gym_id, id),
  check ((status = 'voided') = (voided_at is not null))
);
create index payments_member_idx on public.payments (gym_id, member_id, received_at desc);
create index payments_received_idx on public.payments (gym_id, received_at desc);

-- Imputación de un pago a una obligación. Un pago puede cubrir varias obligaciones y una
-- obligación puede recibir varios pagos (parciales). Lo no imputado es saldo a favor.
create table public.payment_allocations (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null,
  payment_id uuid not null,
  charge_id uuid not null,
  amount numeric(12, 2) not null check (amount > 0),
  created_by uuid,
  created_at timestamptz not null default now(),
  foreign key (gym_id, payment_id) references public.payments (gym_id, id),
  foreign key (gym_id, charge_id) references public.charges (gym_id, id)
);
create index payment_allocations_charge_idx on public.payment_allocations (charge_id);
create index payment_allocations_payment_idx on public.payment_allocations (payment_id);

-- ---------- Control de acceso ----------
-- Credenciales (QR). Sólo se guarda el hash SHA-256 del token; el token se muestra una vez.
create table public.member_credentials (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null,
  member_id uuid not null,
  token_hash bytea not null unique,
  active boolean not null default true,
  created_by uuid,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  foreign key (gym_id, member_id) references public.members (gym_id, id),
  check (active = (revoked_at is null))
);
create unique index member_credentials_one_active on public.member_credentials (member_id) where active;

create table public.access_events (
  id uuid primary key default gen_random_uuid(),
  gym_id uuid not null,
  branch_id uuid not null,
  member_id uuid,
  membership_id uuid,
  direction public.access_direction not null default 'in',
  method public.access_method not null default 'manual',
  result public.access_result not null,
  reason text not null check (char_length(reason) <= 60),
  consumed_visit boolean not null default false,
  occurred_at timestamptz not null default now(),
  recorded_by uuid,
  idempotency_key uuid not null,
  unique (gym_id, idempotency_key),
  foreign key (gym_id, branch_id) references public.branches (gym_id, id),
  foreign key (gym_id, member_id) references public.members (gym_id, id),
  foreign key (gym_id, membership_id) references public.memberships (gym_id, id),
  check (not consumed_visit or (result = 'granted' and membership_id is not null))
);
create index access_events_member_idx on public.access_events (gym_id, member_id, occurred_at desc);
create index access_events_gym_idx on public.access_events (gym_id, occurred_at desc);

-- ---------- Auditoría (sólo inserción) ----------
create table public.audit_log (
  id bigint generated always as identity primary key,
  gym_id uuid,
  actor_id uuid,
  action text not null,
  table_name text not null,
  record_id uuid,
  old_data jsonb,
  new_data jsonb,
  created_at timestamptz not null default now()
);
create index audit_log_gym_idx on public.audit_log (gym_id, created_at desc);
create index audit_log_record_idx on public.audit_log (record_id);

-- ---------- Vistas de saldos (respetan RLS del que consulta) ----------
create view public.charge_balances with (security_invoker = true) as
select
  c.id as charge_id, c.gym_id, c.member_id, c.membership_id, c.description, c.period, c.due_date,
  c.status, c.created_at,
  c.amount as base_amount,
  coalesce(adj.surcharges, 0)::numeric(12, 2) as surcharges,
  coalesce(adj.discounts, 0)::numeric(12, 2) as discounts,
  (c.amount + coalesce(adj.surcharges, 0) - coalesce(adj.discounts, 0))::numeric(12, 2) as total,
  coalesce(al.paid, 0)::numeric(12, 2) as paid,
  case when c.status = 'void' then 0
       else greatest(c.amount + coalesce(adj.surcharges, 0) - coalesce(adj.discounts, 0) - coalesce(al.paid, 0), 0)
  end::numeric(12, 2) as balance,
  case
    when c.status = 'void' then 'void'
    when c.amount + coalesce(adj.surcharges, 0) - coalesce(adj.discounts, 0) - coalesce(al.paid, 0) <= 0 then 'paid'
    when coalesce(al.paid, 0) > 0 then 'partial'
    else 'pending'
  end as payment_state
from public.charges c
left join lateral (
  select sum(a.amount) filter (where a.kind = 'surcharge') as surcharges,
         sum(a.amount) filter (where a.kind = 'discount') as discounts
  from public.charge_adjustments a where a.charge_id = c.id
) adj on true
left join lateral (
  select sum(pa.amount) as paid
  from public.payment_allocations pa
  join public.payments p on p.id = pa.payment_id and p.status = 'confirmed'
  where pa.charge_id = c.id
) al on true;

create view public.payment_balances with (security_invoker = true) as
select
  p.id as payment_id, p.gym_id, p.member_id, p.amount, p.status, p.received_at,
  coalesce(al.allocated, 0)::numeric(12, 2) as allocated,
  case when p.status = 'confirmed' then p.amount - coalesce(al.allocated, 0) else 0 end::numeric(12, 2) as unallocated
from public.payments p
left join lateral (
  select sum(pa.amount) as allocated from public.payment_allocations pa where pa.payment_id = p.id
) al on true;

create view public.member_balances with (security_invoker = true) as
select
  m.id as member_id, m.gym_id,
  coalesce((select sum(cb.balance) from public.charge_balances cb where cb.member_id = m.id and cb.status = 'open'), 0)::numeric(12, 2) as debt,
  coalesce((select sum(cb.balance) from public.charge_balances cb
            where cb.member_id = m.id and cb.status = 'open' and cb.due_date < current_date), 0)::numeric(12, 2) as overdue_debt,
  coalesce((select sum(pb.unallocated) from public.payment_balances pb where pb.member_id = m.id), 0)::numeric(12, 2) as credit
from public.members m;
