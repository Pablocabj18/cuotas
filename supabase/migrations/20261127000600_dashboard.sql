-- 0600 · Resumen del gimnasio y accesos con nombre del socio.

-- Se agrega el nombre del socio al historial de accesos (columna nueva al final: compatible).
create or replace view public.access_overview with (security_invoker = true) as
select e.*, b.name as branch_name, ms.product_name as membership_name, m.full_name as member_name
from public.access_events e
join public.branches b on b.id = e.branch_id
left join public.memberships ms on ms.id = e.membership_id
left join public.members m on m.id = e.member_id;

-- Números del día y del mes. SECURITY INVOKER: corre con los permisos de quien consulta,
-- así que la RLS se aplica igual que en cualquier SELECT (un profesor ve montos en 0).
create or replace function public.gym_dashboard(p_gym uuid) returns jsonb
language sql stable security invoker set search_path = '' as $$
  with g as (
    select id, timezone, app.local_today(timezone) as today from public.gyms where id = p_gym
  ),
  pays as (
    select p.amount, p.method, (p.received_at at time zone g.timezone)::date as day
    from public.payments p, g
    where p.gym_id = g.id and p.status = 'confirmed'
      and (p.received_at at time zone g.timezone)::date >= date_trunc('month', g.today)::date
  ),
  acc as (
    select e.result, e.direction from public.access_events e, g
    where e.gym_id = g.id and (e.occurred_at at time zone g.timezone)::date = g.today
  )
  select jsonb_build_object(
    'today', (select today from g),
    'collected_today', coalesce((select sum(amount) from pays, g where day = g.today), 0),
    'collected_month', coalesce((select sum(amount) from pays), 0),
    'payments_month', (select count(*) from pays),
    'by_method', coalesce((select jsonb_agg(jsonb_build_object('method', method, 'total', total) order by total desc)
                           from (select method, sum(amount) as total from pays group by method) x), '[]'::jsonb),
    'debt_total', coalesce((select sum(debt) from public.member_balances where gym_id = p_gym), 0),
    'overdue_total', coalesce((select sum(overdue_debt) from public.member_balances where gym_id = p_gym), 0),
    'members_active', (select count(*) from public.members where gym_id = p_gym and status = 'active'),
    'members_overdue', (select count(*) from public.member_balances where gym_id = p_gym and overdue_debt > 0),
    'entries_today', (select count(*) from acc where result = 'granted' and direction = 'in'),
    'denied_today', (select count(*) from acc where result = 'denied')
  )
$$;

revoke all on function public.gym_dashboard(uuid) from public, anon;
grant execute on function public.gym_dashboard(uuid) to authenticated;
grant select on public.access_overview to authenticated;
