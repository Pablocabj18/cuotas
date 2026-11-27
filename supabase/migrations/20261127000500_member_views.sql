-- 0500 · Vistas de lectura para la gestión de socios.
-- Todas con security_invoker: respetan la RLS de quien consulta (un profesor no ve montos).

-- "Hoy" según la zona horaria de cada gimnasio, no la del servidor (UTC).
create or replace function app.local_today(p_tz text) returns date
language sql stable set search_path = '' as $$ select (now() at time zone p_tz)::date $$;
grant execute on function app.local_today(text) to authenticated;

-- La deuda vencida se calcula con la fecha local del gimnasio.
create or replace view public.member_balances with (security_invoker = true) as
select
  m.id as member_id, m.gym_id,
  coalesce((select sum(cb.balance) from public.charge_balances cb where cb.member_id = m.id and cb.status = 'open'), 0)::numeric(12, 2) as debt,
  coalesce((select sum(cb.balance) from public.charge_balances cb
            where cb.member_id = m.id and cb.status = 'open' and cb.due_date < app.local_today(g.timezone)), 0)::numeric(12, 2) as overdue_debt,
  coalesce((select sum(pb.unallocated) from public.payment_balances pb where pb.member_id = m.id), 0)::numeric(12, 2) as credit
from public.members m
join public.gyms g on g.id = m.gym_id;

-- Estado de cada membresía, derivado de las fechas y los ingresos.
create view public.membership_overview with (security_invoker = true) as
select
  ms.*,
  case when ms.visits_total is null then null else ms.visits_total - ms.visits_used end as visits_left,
  case
    when ms.status = 'cancelled' then 'cancelled'
    when ms.start_date > app.local_today(g.timezone) then 'upcoming'
    when ms.end_date < app.local_today(g.timezone) then 'expired'
    when ms.visits_total is not null and ms.visits_used >= ms.visits_total then 'exhausted'
    else 'active'
  end as state
from public.memberships ms
join public.gyms g on g.id = ms.gym_id;

-- Una fila por socio con todo lo que necesita el listado.
--  standing: inactive | overdue (deuda vencida) | pending (deuda por vencer) | no_plan | ok
create view public.member_overview with (security_invoker = true) as
select
  m.id, m.gym_id, m.full_name, m.document_id, m.email, m.phone, m.birth_date, m.emergency_contact,
  m.notes, m.status, m.home_branch_id, m.member_since, m.created_at, m.updated_at,
  b.debt, b.overdue_debt, b.credit,
  cm.id as current_membership_id,
  cm.product_id as current_product_id,
  cm.product_name as current_plan,
  cm.kind as current_kind,
  cm.end_date as current_end_date,
  cm.visits_left as current_visits_left,
  la.occurred_at as last_access_at,
  case
    when m.status = 'inactive' then 'inactive'
    when b.overdue_debt > 0 then 'overdue'
    when b.debt > 0 then 'pending'
    when cm.id is null then 'no_plan'
    else 'ok'
  end as standing
from public.members m
join public.member_balances b on b.member_id = m.id
left join lateral (
  select mo.* from public.membership_overview mo
  where mo.member_id = m.id and mo.state = 'active'
  order by (mo.visits_total is not null), mo.end_date desc
  limit 1
) cm on true
left join lateral (
  select e.occurred_at from public.access_events e
  where e.member_id = m.id and e.result = 'granted' and e.direction = 'in'
  order by e.occurred_at desc limit 1
) la on true;

grant select on public.member_balances, public.membership_overview, public.member_overview to authenticated;

-- Pagos con lo imputado y el saldo a favor.
create view public.payment_overview with (security_invoker = true) as
select p.*, pb.allocated, pb.unallocated
from public.payments p
join public.payment_balances pb on pb.payment_id = p.id;

-- Historial de accesos con nombres legibles.
create view public.access_overview with (security_invoker = true) as
select e.*, b.name as branch_name, ms.product_name as membership_name
from public.access_events e
join public.branches b on b.id = e.branch_id
left join public.memberships ms on ms.id = e.membership_id;

grant select on public.payment_overview, public.access_overview to authenticated;
