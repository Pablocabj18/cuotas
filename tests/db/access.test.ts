// Integración: control de acceso (recepción), pases por ingresos, reglas de deuda, QR e idempotencia.
import { beforeEach, describe, expect, test } from "vitest";
import { createDb, key, rejects, seedTwoGyms, TestDb } from "./harness";

let db: TestDb;
let s: Awaited<ReturnType<typeof seedTwoGyms>>;

type Access = { result: "granted" | "denied"; reason: string; visits_remaining: number | null; consumed_visit: boolean; event_id: string };

const checkIn = (extra: Record<string, unknown> = {}, user?: string) =>
  db.rpc<Access>(user ?? s.receptionA, "check_in", {
    p_gym: s.gymA, p_branch: s.branchA, p_idempotency_key: key(), p_member: s.memberA, ...extra
  });

const sell = (product: string, extra: Record<string, unknown> = {}) =>
  db.rpc<string>(s.ownerA, "sell_membership", { p_gym: s.gymA, p_member: s.memberA, p_product: product, p_idempotency_key: key(), ...extra });

const daysFromToday = async (n: number) =>
  (await db.admin<{ d: string }>("select ((now() at time zone 'America/Argentina/Buenos_Aires')::date + $1::int)::text as d", [n]))[0].d;

const setGym = (sql: string) => db.as(s.ownerA, `update public.gyms set ${sql} where id = $1`, [s.gymA]);

beforeEach(async () => {
  db = await createDb();
  s = await seedTwoGyms(db);
});

describe("membresías por tiempo", () => {
  test("sin membresía: rechazado y registrado", async () => {
    const r = await checkIn();
    expect(r).toMatchObject({ result: "denied", reason: "no_membership" });
    const events = await db.as(s.ownerA, "select result, reason from public.access_events where member_id = $1", [s.memberA]);
    expect(events).toEqual([{ result: "denied", reason: "no_membership" }]);
  });

  test("membresía vigente: aceptado sin consumir nada", async () => {
    await sell(s.monthlyA);
    expect(await checkIn()).toMatchObject({ result: "granted", reason: "ok", consumed_visit: false });
  });

  test("ingreso duplicado dentro de la ventana: rechazado", async () => {
    await sell(s.monthlyA);
    await checkIn();
    expect(await checkIn()).toMatchObject({ result: "denied", reason: "duplicate_entry" });
  });

  test("vencida y todavía no iniciada", async () => {
    await sell(s.monthlyA, { p_start: await daysFromToday(-45) });
    expect((await checkIn()).reason).toBe("membership_expired");
    await sell(s.monthlyA, { p_start: await daysFromToday(3) });
    expect((await checkIn()).reason).toBe("membership_not_started");
  });

  test("membresía cancelada no da acceso", async () => {
    const ms = await sell(s.monthlyA);
    await db.rpc(s.ownerA, "cancel_membership", { p_gym: s.gymA, p_membership: ms, p_reason: "baja voluntaria" });
    expect((await checkIn()).reason).toBe("no_membership");
  });

  test("socio dado de baja: rechazado", async () => {
    await sell(s.monthlyA);
    await db.as(s.ownerA, "update public.members set status = 'inactive' where id = $1", [s.memberA]);
    expect((await checkIn()).reason).toBe("member_inactive");
  });

  test("restricción de días: fuera de horario", async () => {
    const [{ dow }] = await db.admin<{ dow: number }>(
      "select extract(dow from now() at time zone 'America/Argentina/Buenos_Aires')::int as dow");
    const otherDays = [0, 1, 2, 3, 4, 5, 6].filter((d) => d !== dow);
    const p = await s.product(s.ownerA, s.gymA, { name: "Fin de semana", allowed_weekdays: otherDays });
    await sell(p);
    expect((await checkIn()).reason).toBe("outside_schedule");
  });

  test("restricción de sucursal", async () => {
    const [b2] = await db.as<{ id: string }>(s.ownerA,
      "insert into public.branches (gym_id, name) values ($1, 'Sede Norte') returning id", [s.gymA]);
    const p = await s.product(s.ownerA, s.gymA, { name: "Sólo Norte" });
    await db.as(s.ownerA, "insert into public.product_branches (gym_id, product_id, branch_id) values ($1, $2, $3)", [s.gymA, p, b2.id]);
    await sell(p);
    expect((await checkIn()).reason).toBe("branch_not_allowed");
    expect((await checkIn({ p_branch: b2.id })).result).toBe("granted");
  });
});

describe("pases por cantidad de ingresos", () => {
  let pack: string;
  beforeEach(async () => {
    pack = await s.product(s.ownerA, s.gymA, {
      name: "Pack 3 clases", kind: "visit_pack", visits_included: 3, duration_unit: "month", duration_count: 2, price: 12000
    });
    await setGym("duplicate_entry_minutes = 0");
  });

  test("descuenta un ingreso sólo cuando el acceso es válido", async () => {
    await sell(pack);
    const r1 = await checkIn();
    expect(r1).toMatchObject({ result: "granted", consumed_visit: true, visits_remaining: 2 });
    await db.as(s.ownerA, "update public.members set status = 'inactive' where id = $1", [s.memberA]);
    const denied = await checkIn();
    expect(denied).toMatchObject({ result: "denied", consumed_visit: false });
    const [ms] = await db.as<{ visits_used: number }>(s.ownerA, "select visits_used from public.memberships");
    expect(ms.visits_used).toBe(1);
  });

  test("sin ingresos disponibles: rechazado; no se pasa del total", async () => {
    await sell(pack);
    for (let i = 0; i < 3; i++) expect((await checkIn()).result).toBe("granted");
    expect(await checkIn()).toMatchObject({ result: "denied", reason: "no_visits_left" });
    const [ms] = await db.as<{ visits_used: number }>(s.ownerA, "select visits_used from public.memberships");
    expect(ms.visits_used).toBe(3);
  });

  test("tope diario de ingresos", async () => {
    const p = await s.product(s.ownerA, s.gymA, {
      name: "Pack 1 por día", kind: "visit_pack", visits_included: 10, max_visits_per_day: 1, duration_unit: "month", duration_count: 1
    });
    await sell(p);
    expect((await checkIn()).result).toBe("granted");
    expect(await checkIn()).toMatchObject({ result: "denied", reason: "daily_limit_reached" });
  });

  test("con membresía por tiempo y pack, usa la de tiempo y no consume el pack", async () => {
    await sell(pack);
    await sell(s.monthlyA);
    expect(await checkIn()).toMatchObject({ result: "granted", consumed_visit: false });
  });

  test("reintento con la misma clave (doble lectura del QR): no consume dos veces", async () => {
    await sell(pack);
    const k = key();
    const a = await checkIn({ p_idempotency_key: k });
    const b = await checkIn({ p_idempotency_key: k });
    expect(b.event_id).toBe(a.event_id);
    const [ms] = await db.as<{ visits_used: number }>(s.ownerA, "select visits_used from public.memberships");
    expect(ms.visits_used).toBe(1);
  });

  test("la base impide superar el total aunque se saltee la RPC", async () => {
    await sell(pack);
    await rejects(db.admin("update public.memberships set visits_used = 4"), "check");
  });
});

describe("reglas de deuda", () => {
  beforeEach(async () => {
    await sell(s.monthlyA);
    // Obligación vencida hace 10 días.
    await db.rpc(s.ownerA, "create_charge", {
      p_gym: s.gymA, p_member: s.memberA, p_description: "Cuota atrasada", p_amount: 30000,
      p_due_date: await daysFromToday(-10), p_idempotency_key: key()
    });
  });

  test("política 'ignore': entra aunque deba", async () => {
    expect((await checkIn()).result).toBe("granted");
  });

  test("política 'block_overdue': rechaza con deuda vencida", async () => {
    await setGym("debt_policy = 'block_overdue'");
    expect((await checkIn()).reason).toBe("overdue_debt");
  });

  test("respeta los días de gracia", async () => {
    await setGym("debt_policy = 'block_overdue', debt_grace_days = 15");
    expect((await checkIn()).result).toBe("granted");
  });

  test("al pagar la deuda vuelve a entrar", async () => {
    await setGym("debt_policy = 'block_overdue', duplicate_entry_minutes = 0");
    expect((await checkIn()).result).toBe("denied");
    await db.rpcRows(s.cashierA, "register_payment", { p_gym: s.gymA, p_member: s.memberA, p_amount: 60000, p_method: "cash", p_idempotency_key: key() });
    expect((await checkIn()).result).toBe("granted");
  });
});

describe("QR y recepción", () => {
  test("ingreso con QR; el QR anterior queda revocado", async () => {
    await sell(s.monthlyA);
    await setGym("duplicate_entry_minutes = 0");
    const oldToken = await db.rpc<string>(s.receptionA, "issue_member_qr", { p_gym: s.gymA, p_member: s.memberA });
    const token = await db.rpc<string>(s.receptionA, "issue_member_qr", { p_gym: s.gymA, p_member: s.memberA });
    expect(token).toMatch(/^gq1\.[0-9a-f]{64}$/);
    expect((await checkIn({ p_member: null, p_qr_token: token })).result).toBe("granted");
    const r = await checkIn({ p_member: null, p_qr_token: oldToken });
    expect(r).toMatchObject({ result: "denied", reason: "invalid_credential" });
  });

  test("un QR de otro gimnasio no sirve", async () => {
    const tokenB = await db.rpc<string>(s.ownerB, "issue_member_qr", { p_gym: s.gymB, p_member: s.memberB });
    expect((await checkIn({ p_member: null, p_qr_token: tokenB })).reason).toBe("invalid_credential");
  });

  test("recepcionista asignado a una sucursal no registra en otra", async () => {
    const [b2] = await db.as<{ id: string }>(s.ownerA, "insert into public.branches (gym_id, name) values ($1, 'Sede Sur') returning id", [s.gymA]);
    await db.rpc(s.ownerA, "set_staff", { p_gym: s.gymA, p_email: "reception-a@test.local", p_role: "receptionist", p_branch: b2.id });
    await rejects(checkIn(), "forbidden");
    await sell(s.monthlyA);
    expect((await checkIn({ p_branch: b2.id })).result).toBe("granted");
  });

  test("salida registrada e historial de entradas y salidas", async () => {
    await sell(s.monthlyA);
    await checkIn();
    await db.rpc(s.receptionA, "check_out", { p_gym: s.gymA, p_branch: s.branchA, p_member: s.memberA, p_idempotency_key: key() });
    const rows = await db.as<{ direction: string }>(s.receptionA,
      "select direction from public.access_events where member_id = $1 order by occurred_at, direction", [s.memberA]);
    expect(rows.map((r) => r.direction).sort()).toEqual(["in", "out"]);
  });

  test("debe indicar socio o QR, no ambos ni ninguno", async () => {
    await rejects(checkIn({ p_member: null }), "member_or_token_required");
    await rejects(checkIn({ p_qr_token: "x" }), "member_or_token_required");
  });
});
