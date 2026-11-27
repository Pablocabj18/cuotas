// Integración: membresías, obligaciones, pagos parciales/anticipados, ajustes, anulaciones e idempotencia.
import { beforeEach, describe, expect, test } from "vitest";
import { createDb, key, rejects, seedTwoGyms, TestDb } from "./harness";

let db: TestDb;
let s: Awaited<ReturnType<typeof seedTwoGyms>>;

// Fechas relativas a hoy: la base rechaza membresías con inicio de más de 60 días atrás.
const ym = (offset: number) => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + offset); return d.toISOString().slice(0, 7); };
const M1 = ym(1), M2 = ym(2), M3 = ym(3), M4 = ym(4);

const balances = (memberId: string) =>
  db.as<{ charge_id: string; total: string; paid: string; balance: string; payment_state: string; status: string }>(
    s.ownerA, "select * from public.charge_balances where member_id = $1 order by due_date, created_at", [memberId]);

const memberBalance = async (memberId: string) =>
  (await db.as<{ debt: string; credit: string }>(s.ownerA, "select debt, credit from public.member_balances where member_id = $1", [memberId]))[0];

const pay = (amount: number, extra: Record<string, unknown> = {}) =>
  db.rpcRows<{ payment_id: string; receipt_number: string; allocated: string; unallocated: string }>(s.cashierA, "register_payment", {
    p_gym: s.gymA, p_member: s.memberA, p_amount: amount, p_method: "cash", p_idempotency_key: key(), ...extra
  }).then((r) => r[0]);

const sell = (product = s.monthlyA, extra: Record<string, unknown> = {}) =>
  db.rpc<string>(s.ownerA, "sell_membership", { p_gym: s.gymA, p_member: s.memberA, p_product: product, p_idempotency_key: key(), ...extra });

beforeEach(async () => {
  db = await createDb();
  s = await seedTwoGyms(db);
});

describe("membresía y obligación", () => {
  test("vender un plan crea la membresía con foto del precio y una obligación separada", async () => {
    const ms = await sell();
    const [m] = await db.as<any>(s.ownerA, "select * from public.memberships where id = $1", [ms]);
    expect(m.price).toBe("30000.00");
    expect(m.product_name).toBe("Pase libre mensual");
    const [c] = await balances(s.memberA);
    expect(c.total).toBe("30000.00");
    expect(c.payment_state).toBe("pending");
  });

  test("cambiar el precio del producto no altera lo ya vendido", async () => {
    await sell();
    await db.as(s.ownerA, "update public.products set price = 45000 where id = $1", [s.monthlyA]);
    const [c] = await balances(s.memberA);
    expect(c.total).toBe("30000.00");
  });

  test("la venta es idempotente", async () => {
    const k = key();
    const a = await sell(s.monthlyA, { p_idempotency_key: k });
    const b = await sell(s.monthlyA, { p_idempotency_key: k });
    expect(a).toBe(b);
    expect(await balances(s.memberA)).toHaveLength(1);
  });

  test("no se vende a un socio dado de baja", async () => {
    await db.as(s.ownerA, "update public.members set status = 'inactive' where id = $1", [s.memberA]);
    await rejects(sell(), "member_inactive");
  });

  test("descuento en la venta requiere motivo y no puede superar el precio", async () => {
    await rejects(sell(s.monthlyA, { p_discount: 5000 }), "reason_required");
    await rejects(sell(s.monthlyA, { p_discount: 40000, p_discount_reason: "promo" }), "discount_exceeds_total");
    await sell(s.monthlyA, { p_discount: 5000, p_discount_reason: "promo amigo" });
    const [c] = await balances(s.memberA);
    expect(c.total).toBe("25000.00");
  });

  test("duraciones: trimestral, anual y pase diario", async () => {
    const q = await s.product(s.ownerA, s.gymA, { name: "Trimestral", duration_count: 3, price: 80000 });
    const y = await s.product(s.ownerA, s.gymA, { name: "Anual", duration_unit: "year", price: 300000 });
    const d = await s.product(s.ownerA, s.gymA, { name: "Pase diario", kind: "day_pass", duration_unit: "day", price: 5000 });
    const start = `${M1}-15`;
    const ends: Record<string, string> = {};
    for (const [name, id] of [["q", q], ["y", y], ["d", d]]) {
      const ms = await sell(id, { p_start: start });
      ends[name] = (await db.admin<{ e: string }>("select end_date::text as e from public.memberships where id = $1", [ms]))[0].e;
    }
    const y1 = Number(M1.slice(0, 4)) + 1;
    expect(ends).toEqual({ q: `${ym(4)}-14`, y: `${y1}-${M1.slice(5)}-14`, d: `${M1}-15` });
  });

  test("las reglas de producto se validan en la base", async () => {
    await rejects(s.product(s.ownerA, s.gymA, { name: "Pack sin ingresos", kind: "visit_pack" }), "check");
    await rejects(s.product(s.ownerA, s.gymA, { name: "Diario raro", kind: "day_pass", duration_unit: "month" }), "check");
    await rejects(s.product(s.ownerA, s.gymA, { name: "Negativo", price: -1 }), "check");
  });
});

describe("pagos", () => {
  test("pago parcial y luego completo de una misma obligación", async () => {
    await sell();
    const p1 = await pay(10000);
    expect(p1.allocated).toBe("10000.00");
    expect((await balances(s.memberA))[0].payment_state).toBe("partial");
    await pay(20000);
    const [c] = await balances(s.memberA);
    expect(c.payment_state).toBe("paid");
    expect(c.balance).toBe("0.00");
    const allocs = await db.as(s.ownerA, "select * from public.payment_allocations where charge_id = $1", [c.charge_id]);
    expect(allocs).toHaveLength(2);
  });

  test("pago anticipado queda como saldo a favor y se aplica al vender", async () => {
    const p = await pay(50000);
    expect(p.unallocated).toBe("50000.00");
    expect((await memberBalance(s.memberA)).credit).toBe("50000.00");
    await sell();
    const [c] = await balances(s.memberA);
    expect(c.payment_state).toBe("paid");
    expect(await memberBalance(s.memberA)).toEqual({ debt: "0.00", credit: "20000.00" });
  });

  test("un pago cubre varias obligaciones, de la más vieja a la más nueva", async () => {
    await sell(s.monthlyA, { p_start: `${M1}-01` });
    await sell(s.monthlyA, { p_start: `${M2}-01` });
    await pay(45000);
    const [oct, nov] = await balances(s.memberA);
    expect(oct.payment_state).toBe("paid");
    expect(nov.payment_state).toBe("partial");
    expect(nov.balance).toBe("15000.00");
  });

  test("imputación explícita a una obligación elegida", async () => {
    await sell(s.monthlyA, { p_start: `${M1}-01` });
    await sell(s.monthlyA, { p_start: `${M2}-01` });
    const [, nov] = await balances(s.memberA);
    await pay(30000, { p_charge_ids: [nov.charge_id] });
    const [oct2, nov2] = await balances(s.memberA);
    expect(oct2.payment_state).toBe("pending");
    expect(nov2.payment_state).toBe("paid");
  });

  test("reintentar el mismo pago no lo duplica", async () => {
    await sell();
    const k = key();
    const a = await pay(30000, { p_idempotency_key: k });
    const b = await pay(30000, { p_idempotency_key: k });
    expect(b.payment_id).toBe(a.payment_id);
    expect(b.receipt_number).toBe(a.receipt_number);
    expect(await db.as(s.ownerA, "select * from public.payments where member_id = $1", [s.memberA])).toHaveLength(1);
    await rejects(pay(1, { p_idempotency_key: k }), "idempotency_conflict");
  });

  test("comprobantes correlativos por gimnasio, independientes entre gimnasios", async () => {
    const a1 = await pay(100);
    const a2 = await pay(100);
    const [b1] = await db.rpcRows<{ receipt_number: string }>(s.ownerB, "register_payment", {
      p_gym: s.gymB, p_member: s.memberB, p_amount: 100, p_method: "transfer", p_idempotency_key: key()
    });
    expect([a1.receipt_number, a2.receipt_number, b1.receipt_number].map(Number)).toEqual([1, 2, 1]);
  });

  test("validaciones de monto y fecha del lado servidor", async () => {
    await rejects(pay(0), "invalid_amount");
    await rejects(pay(-5), "invalid_amount");
    await rejects(pay(10.555), "invalid_amount");
    await rejects(pay(100, { p_received_at: "2099-01-01T00:00:00Z" }), "date_in_future");
    await rejects(pay(100, { p_method: "bitcoin" }), "invalid input value for enum");
  });

  test("anular un pago lo deja en el historial y reabre la deuda", async () => {
    await sell();
    const p = await pay(30000);
    await rejects(db.rpc(s.ownerA, "void_payment", { p_gym: s.gymA, p_payment: p.payment_id, p_reason: "" }), "reason_required");
    await db.rpc(s.ownerA, "void_payment", { p_gym: s.gymA, p_payment: p.payment_id, p_reason: "billete falso" });
    const [c] = await balances(s.memberA);
    expect(c.payment_state).toBe("pending");
    const [row] = await db.as<any>(s.ownerA, "select status, void_reason, voided_by from public.payments where id = $1", [p.payment_id]);
    expect(row).toEqual({ status: "voided", void_reason: "billete falso", voided_by: s.ownerA });
    await rejects(db.rpc(s.ownerA, "void_payment", { p_gym: s.gymA, p_payment: p.payment_id, p_reason: "otra vez" }), "payment_already_voided");
  });

  test("conciliación marca pagos una sola vez", async () => {
    const p = await pay(100);
    expect(await db.rpc(s.cashierA, "reconcile_payments", { p_gym: s.gymA, p_payment_ids: [p.payment_id], p_reference: "Extracto 11/2026" })).toBe(1);
    expect(await db.rpc(s.cashierA, "reconcile_payments", { p_gym: s.gymA, p_payment_ids: [p.payment_id], p_reference: "otra" })).toBe(0);
  });
});

describe("ajustes y anulación de obligaciones", () => {
  test("recargo y descuento modifican el total sin tocar el monto original", async () => {
    await sell();
    const [c] = await balances(s.memberA);
    await db.rpc(s.cashierA, "add_charge_adjustment", { p_gym: s.gymA, p_charge: c.charge_id, p_kind: "surcharge", p_amount: 3000, p_reason: "fuera de término" });
    await db.rpc(s.ownerA, "add_charge_adjustment", { p_gym: s.gymA, p_charge: c.charge_id, p_kind: "discount", p_amount: 1000, p_reason: "cortesía" });
    const [c2] = await db.as<any>(s.ownerA, "select base_amount, total from public.charge_balances where charge_id = $1", [c.charge_id]);
    expect(c2).toEqual({ base_amount: "30000.00", total: "32000.00" });
    await rejects(db.rpc(s.ownerA, "add_charge_adjustment", { p_gym: s.gymA, p_charge: c.charge_id, p_kind: "discount", p_amount: 50000, p_reason: "excesivo" }), "discount_exceeds_total");
  });

  test("no se anula una obligación con pagos; sin pagos sí, con motivo", async () => {
    await sell();
    const [c] = await balances(s.memberA);
    const p = await pay(100);
    await rejects(db.rpc(s.ownerA, "void_charge", { p_gym: s.gymA, p_charge: c.charge_id, p_reason: "error" }), "charge_has_payments");
    await db.rpc(s.ownerA, "void_payment", { p_gym: s.gymA, p_payment: p.payment_id, p_reason: "error de carga" });
    await db.rpc(s.ownerA, "void_charge", { p_gym: s.gymA, p_charge: c.charge_id, p_reason: "venta duplicada" });
    expect((await balances(s.memberA))[0].status).toBe("void");
  });

  test("cargo manual idempotente que usa el saldo a favor", async () => {
    await pay(2000);
    const k = key();
    const args = { p_gym: s.gymA, p_member: s.memberA, p_description: "Toalla", p_amount: 1500, p_due_date: "2026-11-30", p_idempotency_key: k };
    const a = await db.rpc(s.cashierA, "create_charge", args);
    const b = await db.rpc(s.cashierA, "create_charge", args);
    expect(a).toBe(b);
    expect(await memberBalance(s.memberA)).toEqual({ debt: "0.00", credit: "500.00" });
  });
});

describe("renovaciones", () => {
  test("renueva una sola vez aunque se ejecute varias veces, y se pone al día con períodos atrasados", async () => {
    await sell(s.monthlyA, { p_start: `${M1}-01`, p_auto_renew: true });
    const asOf = `${M3}-27`;
    const n1 = await db.rpc<number>(s.ownerA, "renew_memberships", { p_gym: s.gymA, p_as_of: asOf });
    const n2 = await db.rpc<number>(s.ownerA, "renew_memberships", { p_gym: s.gymA, p_as_of: asOf });
    expect(n1).toBe(3); // M2, M3 y M4 (M3 termina dentro de 7 días)
    expect(n2).toBe(0);
    const starts = (await db.as<{ s: string }>(s.ownerA, "select start_date::text as s from public.memberships order by start_date")).map((r) => r.s);
    expect(starts).toEqual([M1, M2, M3, M4].map((m) => `${m}-01`));
    expect(await balances(s.memberA)).toHaveLength(4);
  });

  test("una membresía cancelada no se renueva", async () => {
    const ms = await sell(s.monthlyA, { p_start: `${M1}-01`, p_auto_renew: true });
    const asOf = `${M3}-27`;
    await db.rpc(s.ownerA, "cancel_membership", { p_gym: s.gymA, p_membership: ms, p_reason: "se mudó" });
    expect(await db.rpc<number>(s.ownerA, "renew_memberships", { p_gym: s.gymA, p_as_of: asOf })).toBe(0);
  });
});
