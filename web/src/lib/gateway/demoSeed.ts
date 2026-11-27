// Datos de ejemplo para el modo demo. Todo se carga con las mismas RPC que usa la app,
// así que los datos de la demo pasan por las mismas validaciones que los reales.
import type { PGlite } from "@electric-sql/pglite";
import { rpcCall, runAs } from "./pgliteEnv";

export const DEMO_EMAIL = "demo@gimnasio.demo";

const MEMBERS: [string, string, string | null][] = [
  ["Lucía Fernández", "11 2345 6789", "32111222"], ["Martín Gómez", "11 3456 7890", "28444555"],
  ["Sofía Romero", "11 4567 8901", null], ["Diego Álvarez", "11 5678 9012", "35666777"],
  ["Valentina Torres", "11 6789 0123", null], ["Tomás Ruiz", "11 7890 1234", "40111000"],
  ["Camila Herrera", "11 2233 4455", null], ["Joaquín Medina", "11 3344 5566", "38999111"],
  ["Florencia Castro", "11 4455 6677", null], ["Agustín Sosa", "11 5566 7788", null],
  ["Micaela Benítez", "11 6677 8899", "41222333"], ["Nicolás Acosta", "11 7788 9900", null],
  ["Julieta Rojas", "11 8899 0011", null], ["Franco Molina", "11 9900 1122", "36555444"]
];

export async function seedDemo(pg: PGlite): Promise<{ userId: string; gymId: string }> {
  const [{ id: userId }] = (await pg.query<{ id: string }>(
    "insert into auth.users (email) values ($1) returning id", [DEMO_EMAIL])).rows;
  const as = <T>(sql: string, params: unknown[] = []) => runAs<T>(pg, userId, sql, params);
  const rpc = async <T>(fn: string, args: Record<string, unknown>) => {
    const { sql, params } = rpcCall(fn, args);
    return (await as<{ r: T }>(`select ${sql} as r`, params))[0].r;
  };
  const days = async (n: number) =>
    (await as<{ d: string }>("select (app.local_today('America/Argentina/Buenos_Aires') + $1::int)::text as d", [n]))[0].d;

  const gymId = await rpc<string>("create_gym", { p_name: "Gimnasio Demo", p_slug: "gimnasio-demo" });
  await as("update public.gyms set transfer_alias = 'gimnasio.demo.mp', due_day = 10 where id = $1", [gymId]);

  const product = async (f: Record<string, unknown>) => {
    const cols = ["gym_id", ...Object.keys(f)];
    const [r] = await as<{ id: string }>(
      `insert into public.products (${cols.join(",")}) values (${cols.map((_, i) => `$${i + 1}`).join(",")}) returning id`,
      [gymId, ...Object.values(f)]);
    return r.id;
  };
  const mensual = await product({ name: "Pase libre mensual", kind: "membership", price: 32000, duration_unit: "month", duration_count: 1, auto_renew_default: true });
  const tresVeces = await product({ name: "3 veces por semana", kind: "membership", price: 26000, duration_unit: "month", duration_count: 1, auto_renew_default: true, max_visits_per_day: 1 });
  const trimestral = await product({ name: "Trimestral", kind: "membership", price: 86000, duration_unit: "month", duration_count: 3 });
  const pack = await product({ name: "Pack 8 clases", kind: "visit_pack", price: 22000, duration_unit: "month", duration_count: 2, visits_included: 8, max_visits_per_day: 1 });
  await product({ name: "Pase diario", kind: "day_pass", price: 6000, duration_unit: "day", duration_count: 1 });
  await product({ name: "Mañanas (lun a vie)", kind: "membership", price: 21000, duration_unit: "month", duration_count: 1, allowed_weekdays: [1, 2, 3, 4, 5], access_start: "07:00", access_end: "12:00" });

  const ids: string[] = [];
  for (const [name, phone, doc] of MEMBERS) {
    const [r] = await as<{ id: string }>(
      "insert into public.members (gym_id, full_name, phone, document_id, member_since) values ($1, $2, $3, $4, $5) returning id",
      [gymId, name, phone, doc, await days(-200 + ids.length * 9)]);
    ids.push(r.id);
  }
  const sell = (member: string, productId: string, start: number, autoRenew = false) => days(start).then((d) =>
    rpc<string>("sell_membership", { p_gym: gymId, p_member: member, p_product: productId, p_idempotency_key: crypto.randomUUID(), p_start: d, p_auto_renew: autoRenew }));
  const pay = (member: string, amount: number, method = "cash") => {
    const c = rpcCall("register_payment", { p_gym: gymId, p_member: member, p_amount: amount, p_method: method, p_idempotency_key: crypto.randomUUID() });
    return as(`select * from ${c.sql}`, c.params);
  };

  // Al día: pagaron todo.
  for (const i of [0, 1, 3, 5, 7]) {
    await sell(ids[i], i % 2 ? tresVeces : mensual, -12, true);
    await pay(ids[i], i % 2 ? 26000 : 32000, i === 1 ? "transfer" : i === 3 ? "mercado_pago" : "cash");
  }
  // Deuda por vencer: cuota paga y un cargo extra que vence en una semana, pagado en parte.
  await sell(ids[2], mensual, -5, true);
  await pay(ids[2], 32000, "transfer");
  await rpc("create_charge", { p_gym: gymId, p_member: ids[2], p_description: "Evaluación física", p_amount: 9000,
    p_due_date: await days(7), p_idempotency_key: crypto.randomUUID() });
  await pay(ids[2], 4000, "cash");
  // Con deuda vencida: el período anterior quedó sin pagar.
  await sell(ids[4], mensual, -40, false);
  await sell(ids[4], mensual, -9, true);
  await pay(ids[4], 32000);
  await sell(ids[6], tresVeces, -45, false);
  // Trimestral pagado por adelantado, con saldo a favor.
  await sell(ids[8], trimestral, -30);
  await pay(ids[8], 90000, "debit_card");
  // Pack de clases con ingresos usados.
  await sell(ids[9], pack, -20);
  await pay(ids[9], 22000, "mercado_pago");
  await sell(ids[11], pack, -50);
  await pay(ids[11], 22000);
  // Sin plan vigente (venció hace un mes) y dado de baja.
  await sell(ids[10], mensual, -58);
  await pay(ids[10], 32000);
  await as("update public.members set status = 'inactive', notes = 'Se mudó a Córdoba' where id = $1", [ids[13]]);

  // Ingresos de hoy y anteriores (los históricos se insertan como superusuario, con fecha pasada).
  const [{ id: branch }] = await as<{ id: string }>("select id from public.branches where gym_id = $1", [gymId]);
  await as("update public.gyms set duplicate_entry_minutes = 0 where id = $1", [gymId]);
  for (const i of [0, 1, 3, 9, 9, 9, 6]) {
    await rpc("check_in", { p_gym: gymId, p_branch: branch, p_member: ids[i], p_idempotency_key: crypto.randomUUID() });
  }
  await as("update public.gyms set duplicate_entry_minutes = 30 where id = $1", [gymId]);
  await pg.query(
    `update public.memberships set visits_used = 6 where member_id = $1`, [ids[11]]);
  await pg.query("alter table public.access_events disable trigger access_events_immutable");
  await pg.query(
    // Los primeros 4 quedan como movimientos de hoy (escalonados); el resto, en días anteriores.
    `update public.access_events set occurred_at = case when n.rn <= 4 then now() - (n.rn * interval '47 minutes')
       else now() - ((n.rn - 3) * interval '26 hours') end
     from (select id as eid, row_number() over (order by occurred_at, id) as rn from public.access_events) n
     where n.eid = access_events.id`);
  await pg.query("alter table public.access_events enable trigger access_events_immutable");

  return { userId, gymId };
}
