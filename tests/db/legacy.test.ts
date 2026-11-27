// Migración desde la versión 1: se crea el esquema viejo con el archivo original, se cargan datos,
// se aplican las migraciones nuevas y se importa. No se debe perder historial.
import { beforeAll, describe, expect, test } from "vitest";
import { createDb, legacySchema, rejects, TestDb } from "./harness";

let db: TestDb;
let owner: string;
let gym: string;

const OPEN = new Date().toISOString().slice(0, 7);
const prev = (() => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); })();

beforeAll(async () => {
  db = await createDb({
    before: async (pg) => {
      await pg.exec(legacySchema());
      await pg.exec(`
        update settings set data = '{"businessName":"Gimnasio Viejo","dueDay":5,"alias":"gym.viejo","countryCode":"549",
          "plans":[{"id":"libre","name":"Pase libre","price":30000},{"id":"2x","name":"2 veces por semana","price":18000}]}' where id = 1;
        insert into members (id, name, phone, plan_id, since, notes, active) values
          ('00000000-0000-0000-0000-000000000001', 'Ana Paga', '11 1111 1111', 'libre', '2026-01-01', 'puntual', true),
          ('00000000-0000-0000-0000-000000000002', 'Beto Debe', null, '2x', '2026-01-01', null, true),
          ('00000000-0000-0000-0000-000000000003', 'Carla Baja', null, 'libre', '2026-01-01', null, false),
          ('00000000-0000-0000-0000-000000000004', 'Dani Plan Borrado', null, 'plan-que-no-existe', '2026-01-01', null, true);
        insert into payments (member_id, period, amount, method, paid_on) values
          ('00000000-0000-0000-0000-000000000001', '${prev}', 30000, 'Efectivo', '${prev}-03'),
          ('00000000-0000-0000-0000-000000000001', '${OPEN}', 30000, 'Transferencia', '${OPEN}-02'),
          ('00000000-0000-0000-0000-000000000002', '${prev}', 18000, 'Mercado Pago', '${prev}-04'),
          ('00000000-0000-0000-0000-000000000003', '${prev}', 30000, 'Tarjeta', '${prev}-05');
      `);
    }
  });
  owner = await db.createUser("dueno@test.local");
  [{ gym }] = await db.admin<{ gym: string }>("select app.import_legacy_data('dueno@test.local', 'gimnasio-viejo') as gym");
});

describe("importación v1 → v2", () => {
  test("las tablas viejas quedan apartadas e inaccesibles por API", async () => {
    expect(await db.admin("select to_regclass('public.legacy_members') as t")).toEqual([{ t: "legacy_members" }]);
    await rejects(db.as(owner, "select * from public.legacy_members"), "permission denied");
    await rejects(db.as(owner, "select * from public.legacy_payments"), "permission denied");
  });

  test("gimnasio con la configuración vieja y el dueño como owner", async () => {
    const [g] = await db.as<any>(owner, "select name, due_day, transfer_alias from public.gyms");
    expect(g).toEqual({ name: "Gimnasio Viejo", due_day: 5, transfer_alias: "gym.viejo" });
    const [st] = await db.as<any>(owner, "select role from public.staff_memberships where user_id = $1", [owner]);
    expect(st.role).toBe("owner");
  });

  test("planes → productos; socios con su estado y referencia vieja", async () => {
    const products = await db.as<{ name: string }>(owner, "select name from public.products where active order by name");
    expect(products.map((p) => p.name)).toEqual(["2 veces por semana", "Pase libre"]);
    const members = await db.as<any>(owner, "select full_name, status, external_ref from public.members order by full_name");
    expect(members).toHaveLength(4);
    expect(members.find((m: any) => m.full_name === "Carla Baja").status).toBe("inactive");
    expect(members[0].external_ref).toMatch(/^v1:/);
  });

  test("todos los pagos viejos existen con su monto, medio y comprobante", async () => {
    const pays = await db.as<any>(owner, "select amount, method, receipt_number from public.payments order by receipt_number");
    expect(pays.map((p: any) => [p.amount, p.method])).toEqual([
      ["30000.00", "cash"], ["18000.00", "mercado_pago"], ["30000.00", "debit_card"], ["30000.00", "transfer"]
    ]);
    expect(pays.map((p: any) => Number(p.receipt_number))).toEqual([1, 2, 3, 4]);
    const total = await db.as<{ t: string }>(owner, "select sum(amount) as t from public.payments");
    expect(total[0].t).toBe("108000.00");
  });

  test("cada pago viejo saldó su obligación del mes", async () => {
    const rows = await db.as<any>(owner,
      "select m.full_name, cb.period, cb.payment_state from public.charge_balances cb join public.members m on m.id = cb.member_id order by 1, 2");
    expect(rows).toEqual([
      { full_name: "Ana Paga", period: prev, payment_state: "paid" },
      { full_name: "Ana Paga", period: OPEN, payment_state: "paid" },
      { full_name: "Beto Debe", period: prev, payment_state: "paid" },
      { full_name: "Beto Debe", period: OPEN, payment_state: "pending" },
      { full_name: "Carla Baja", period: prev, payment_state: "paid" }
      // Dani tiene un plan borrado: queda con el plan de respaldo a $0, sin deuda inventada.
    ]);
  });

  test("el mes abierto queda con renovación automática hacia el mes siguiente", async () => {
    const rows = await db.as<any>(owner,
      "select m.full_name, ms.auto_renew from public.memberships ms join public.members m on m.id = ms.member_id where to_char(ms.start_date,'YYYY-MM') = $1 order by 1", [OPEN]);
    expect(rows).toEqual([
      { full_name: "Ana Paga", auto_renew: true },
      { full_name: "Beto Debe", auto_renew: true },
      { full_name: "Dani Plan Borrado", auto_renew: false }
    ]);
  });

  test("los nuevos comprobantes siguen la numeración", async () => {
    const [m] = await db.as<{ id: string }>(owner, "select id from public.members where full_name = 'Beto Debe'");
    const [p] = await db.rpcRows<{ receipt_number: string }>(owner, "register_payment", {
      p_gym: gym, p_member: m.id, p_amount: 18000, p_method: "cash", p_idempotency_key: crypto.randomUUID()
    });
    expect(Number(p.receipt_number)).toBe(5);
  });
});
