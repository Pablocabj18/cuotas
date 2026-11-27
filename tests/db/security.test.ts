// Tests de seguridad: aislamiento multi-tenant, roles, IDOR y protección del historial.
import { beforeAll, describe, expect, test } from "vitest";
import { createDb, key, rejects, seedTwoGyms, TestDb } from "./harness";

let db: TestDb;
let s: Awaited<ReturnType<typeof seedTwoGyms>>;

const TABLES = ["gyms", "branches", "staff_memberships", "members", "products", "product_branches", "memberships",
  "charges", "charge_adjustments", "payments", "payment_allocations", "member_credentials", "access_events",
  "audit_log", "gym_counters"];

beforeAll(async () => {
  db = await createDb();
  s = await seedTwoGyms(db);
  // Datos financieros en ambos gimnasios.
  await db.rpc(s.ownerA, "sell_membership", { p_gym: s.gymA, p_member: s.memberA, p_product: s.monthlyA, p_idempotency_key: key() });
  await db.rpc(s.ownerB, "sell_membership", { p_gym: s.gymB, p_member: s.memberB, p_product: s.monthlyB, p_idempotency_key: key() });
  await db.rpcRows(s.ownerA, "register_payment", { p_gym: s.gymA, p_member: s.memberA, p_amount: 1000, p_method: "cash", p_idempotency_key: key() });
  await db.rpcRows(s.ownerB, "register_payment", { p_gym: s.gymB, p_member: s.memberB, p_amount: 1000, p_method: "cash", p_idempotency_key: key() });
  await db.rpc(s.ownerB, "check_in", { p_gym: s.gymB, p_branch: s.branchB, p_member: s.memberB, p_idempotency_key: key() });
  await db.rpc(s.ownerA, "check_in", { p_gym: s.gymA, p_branch: s.branchA, p_member: s.memberA, p_idempotency_key: key() });
  await db.rpc(s.ownerB, "issue_member_qr", { p_gym: s.gymB, p_member: s.memberB });
});

describe("anon (sin sesión)", () => {
  test.each(TABLES)("no puede leer %s", async (t) => {
    await rejects(db.as(null, `select * from public.${t}`), "permission denied");
  });

  test("no puede ejecutar RPC", async () => {
    await rejects(db.rpc(null, "create_gym", { p_name: "X", p_slug: "xxx" }), "permission denied");
    await rejects(db.rpcRows(null, "register_payment", {
      p_gym: s.gymA, p_member: s.memberA, p_amount: 1, p_method: "cash", p_idempotency_key: key()
    }), "permission denied");
  });

  test("no puede llamar helpers internos ni la importación", async () => {
    await rejects(db.as(null, "select app.charge_balance(gen_random_uuid())"), "permission denied");
    await rejects(db.as(s.ownerA, "select app.import_legacy_data('owner-a@test.local','x')"), "permission denied");
    await rejects(db.as(s.ownerA, "select app.allocate_payment(gen_random_uuid())"), "permission denied");
  });
});

describe("usuario autenticado sin gimnasio (el agujero de la v1)", () => {
  test.each(TABLES.filter((t) => t !== "gym_counters"))("no ve filas de %s", async (t) => {
    const cols = t === "member_credentials" ? "id" : "*";
    expect(await db.as(s.stranger, `select ${cols} from public.${t}`)).toHaveLength(0);
  });

  test("no puede crear socios en un gimnasio ajeno", async () => {
    await rejects(db.as(s.stranger, "insert into public.members (gym_id, full_name) values ($1, 'Intruso')", [s.gymA]),
      "row-level security");
  });

  test("no puede operar con RPC", async () => {
    await rejects(db.rpc(s.stranger, "check_in", { p_gym: s.gymA, p_branch: s.branchA, p_member: s.memberA, p_idempotency_key: key() }), "forbidden");
  });
});

describe("aislamiento entre gimnasios", () => {
  test.each(["gyms", "branches", "staff_memberships", "members", "products", "memberships", "charges",
    "payments", "payment_allocations", "access_events", "audit_log"])("owner A sólo ve %s de su gimnasio", async (t) => {
    const col = t === "gyms" ? "id" : "gym_id";
    const rows = await db.as<{ g: string }>(s.ownerA, `select ${col} as g from public.${t}`);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.g === s.gymA)).toBe(true);
  });

  test("las vistas de saldos no filtran datos de otro gimnasio", async () => {
    for (const v of ["charge_balances", "payment_balances", "member_balances", "member_overview", "membership_overview", "payment_overview", "access_overview"]) {
      const rows = await db.as<{ gym_id: string }>(s.ownerA, `select gym_id from public.${v}`);
      expect(rows.every((r) => r.gym_id === s.gymA)).toBe(true);
    }
  });

  test("leer un socio de B por id directo devuelve vacío (IDOR)", async () => {
    expect(await db.as(s.ownerA, "select * from public.members where id = $1", [s.memberB])).toHaveLength(0);
  });

  test("no puede modificar un socio de B", async () => {
    const rows = await db.as(s.ownerA, "update public.members set notes = 'hack' where id = $1 returning id", [s.memberB]);
    expect(rows).toHaveLength(0);
    const [m] = await db.admin<{ notes: string | null }>("select notes from public.members where id = $1", [s.memberB]);
    expect(m.notes).toBeNull();
  });

  test("no puede mover un socio propio a otro gimnasio (gym_id no es actualizable)", async () => {
    await rejects(db.as(s.ownerA, "update public.members set gym_id = $1 where id = $2", [s.gymB, s.memberA]), "permission denied");
  });

  test("no puede insertar en B aunque sea owner de A", async () => {
    await rejects(db.as(s.ownerA, "insert into public.members (gym_id, full_name) values ($1, 'X')", [s.gymB]), "row-level security");
    await rejects(db.as(s.ownerA, "insert into public.products (gym_id, name, kind, price, duration_unit, duration_count) values ($1,'X','membership',1,'month',1)", [s.gymB]), "row-level security");
  });

  test("RPC con el gimnasio de B: forbidden", async () => {
    await rejects(db.rpcRows(s.ownerA, "register_payment", {
      p_gym: s.gymB, p_member: s.memberB, p_amount: 100, p_method: "cash", p_idempotency_key: key()
    }), "forbidden");
  });

  test("RPC en A con el socio de B: member_not_found (no revela que existe)", async () => {
    await rejects(db.rpcRows(s.ownerA, "register_payment", {
      p_gym: s.gymA, p_member: s.memberB, p_amount: 100, p_method: "cash", p_idempotency_key: key()
    }), "member_not_found");
    await rejects(db.rpc(s.ownerA, "sell_membership", { p_gym: s.gymA, p_member: s.memberA, p_product: s.monthlyB, p_idempotency_key: key() }), "product_not_found");
    await rejects(db.rpc(s.ownerA, "check_in", { p_gym: s.gymA, p_branch: s.branchB, p_member: s.memberA, p_idempotency_key: key() }), "branch_not_found");
  });

  test("no puede imputar un pago a una obligación de B", async () => {
    const [chargeB] = await db.admin<{ id: string }>("select id from public.charges where gym_id = $1", [s.gymB]);
    await rejects(db.rpcRows(s.ownerA, "register_payment", {
      p_gym: s.gymA, p_member: s.memberA, p_amount: 100, p_method: "cash", p_idempotency_key: key(), p_charge_ids: [chargeB.id]
    }), "charge_not_found");
  });

  test("no puede anular un pago de B", async () => {
    const [payB] = await db.admin<{ id: string }>("select id from public.payments where gym_id = $1", [s.gymB]);
    await rejects(db.rpc(s.ownerA, "void_payment", { p_gym: s.gymA, p_payment: payB.id, p_reason: "intento" }), "payment_not_found");
    await rejects(db.rpc(s.ownerA, "void_payment", { p_gym: s.gymB, p_payment: payB.id, p_reason: "intento" }), "forbidden");
  });

  test("la base impide referencias cruzadas aunque se salteen las RPC (FK compuesta)", async () => {
    await rejects(db.admin(
      "insert into public.charges (gym_id, member_id, description, amount, due_date) values ($1, $2, 'cruzada', 10, current_date)",
      [s.gymA, s.memberB]), "foreign key");
  });
});

describe("tablas financieras: sólo lectura por API", () => {
  test.each(["memberships", "charges", "charge_adjustments", "payments", "payment_allocations", "access_events", "audit_log"])(
    "owner no puede insertar directo en %s", async (t) => {
      await rejects(db.as(s.ownerA, `insert into public.${t} default values`), "permission denied");
    });

  test("owner no puede editar ni borrar pagos directo", async () => {
    await rejects(db.as(s.ownerA, "update public.payments set amount = 1"), "permission denied");
    await rejects(db.as(s.ownerA, "delete from public.payments"), "permission denied");
  });

  test("nadie puede borrar socios (baja lógica)", async () => {
    await rejects(db.as(s.ownerA, "delete from public.members where id = $1", [s.memberA]), "permission denied");
    await rejects(db.admin("delete from public.members where id = $1", [s.memberA]), "immutable_record");
  });

  test("ni el superusuario puede reescribir montos de pagos o borrar historial", async () => {
    await rejects(db.admin("update public.payments set amount = 1 where gym_id = $1", [s.gymA]), "immutable_record");
    await rejects(db.admin("delete from public.payment_allocations"), "immutable_record");
    await rejects(db.admin("delete from public.charges"), "immutable_record");
    await rejects(db.admin("update public.memberships set price = 1"), "immutable_record");
  });

  test("no se puede escalar privilegios insertando en staff_memberships", async () => {
    await rejects(db.as(s.stranger, "insert into public.staff_memberships (gym_id, user_id, role) values ($1, $2, 'owner')", [s.gymA, s.stranger]), "permission denied");
  });

  test("el hash del QR no es legible", async () => {
    await db.rpc(s.ownerA, "issue_member_qr", { p_gym: s.gymA, p_member: s.memberA });
    await rejects(db.as(s.ownerA, "select token_hash from public.member_credentials"), "permission denied");
    expect(await db.as(s.ownerA, "select id, active from public.member_credentials")).toHaveLength(1);
  });

  test("gyms: slug e id no se pueden cambiar", async () => {
    await rejects(db.as(s.ownerA, "update public.gyms set slug = 'robado' where id = $1", [s.gymA]), "permission denied");
  });
});

describe("roles dentro del mismo gimnasio", () => {
  test("trainer no ve dinero ni auditoría", async () => {
    for (const t of ["charges", "payments", "payment_allocations", "charge_adjustments", "audit_log"]) {
      expect(await db.as(s.trainerA, `select * from public.${t}`)).toHaveLength(0);
    }
    expect((await db.as(s.trainerA, "select * from public.members")).length).toBeGreaterThan(0);
  });

  test("trainer no puede cobrar ni registrar ingresos", async () => {
    await rejects(db.rpcRows(s.trainerA, "register_payment", {
      p_gym: s.gymA, p_member: s.memberA, p_amount: 1, p_method: "cash", p_idempotency_key: key()
    }), "forbidden");
    await rejects(db.rpc(s.trainerA, "check_in", { p_gym: s.gymA, p_branch: s.branchA, p_member: s.memberA, p_idempotency_key: key() }), "forbidden");
  });

  test("recepción y caja cobran pero no anulan", async () => {
    const [p] = await db.rpcRows<{ payment_id: string }>(s.receptionA, "register_payment", {
      p_gym: s.gymA, p_member: s.memberA, p_amount: 50, p_method: "cash", p_idempotency_key: key()
    });
    await rejects(db.rpc(s.receptionA, "void_payment", { p_gym: s.gymA, p_payment: p.payment_id, p_reason: "error" }), "forbidden");
    await rejects(db.rpc(s.cashierA, "void_payment", { p_gym: s.gymA, p_payment: p.payment_id, p_reason: "error" }), "forbidden");
    await db.rpc(s.adminA, "void_payment", { p_gym: s.gymA, p_payment: p.payment_id, p_reason: "cargado por error" });
  });

  test("recepción no puede crear productos ni ver la auditoría", async () => {
    await rejects(db.as(s.receptionA, "insert into public.products (gym_id, name, kind, price, duration_unit, duration_count) values ($1,'X','membership',1,'month',1)", [s.gymA]), "row-level security");
    expect(await db.as(s.receptionA, "select * from public.audit_log")).toHaveLength(0);
  });

  test("descuentos sólo owner/admin; recargos también caja", async () => {
    const [c] = await db.as<{ charge_id: string }>(s.ownerA, "select charge_id from public.charge_balances where member_id = $1 and balance > 0", [s.memberA]);
    await rejects(db.rpc(s.cashierA, "add_charge_adjustment", { p_gym: s.gymA, p_charge: c.charge_id, p_kind: "discount", p_amount: 10, p_reason: "amigo" }), "forbidden");
    await db.rpc(s.cashierA, "add_charge_adjustment", { p_gym: s.gymA, p_charge: c.charge_id, p_kind: "surcharge", p_amount: 10, p_reason: "pago fuera de término" });
  });

  test("admin no puede crear owners ni tocar otros admins", async () => {
    await db.createUser("new@test.local");
    await rejects(db.rpc(s.adminA, "set_staff", { p_gym: s.gymA, p_email: "new@test.local", p_role: "owner" }), "forbidden");
    await rejects(db.rpc(s.adminA, "set_staff", { p_gym: s.gymA, p_email: "owner-a@test.local", p_role: "trainer" }), "forbidden");
    await db.rpc(s.adminA, "set_staff", { p_gym: s.gymA, p_email: "new@test.local", p_role: "receptionist" });
  });

  test("nadie cambia su propio rol ni deja el gimnasio sin owner", async () => {
    await rejects(db.rpc(s.ownerA, "set_staff", { p_gym: s.gymA, p_email: "owner-a@test.local", p_role: "trainer" }), "cannot_change_own_role");
  });

  test("un empleado desactivado pierde el acceso al instante", async () => {
    const u = await db.createUser("temp@test.local");
    await db.rpc(s.ownerA, "set_staff", { p_gym: s.gymA, p_email: "temp@test.local", p_role: "cashier" });
    expect((await db.as(u, "select * from public.members")).length).toBeGreaterThan(0);
    await db.rpc(s.ownerA, "set_staff", { p_gym: s.gymA, p_email: "temp@test.local", p_role: "cashier", p_active: false });
    expect(await db.as(u, "select * from public.members")).toHaveLength(0);
  });
});

describe("auditoría", () => {
  test("registra quién hizo cada operación financiera", async () => {
    const rows = await db.as<{ actor_id: string; action: string }>(s.ownerA,
      "select actor_id, action from public.audit_log where table_name = 'payments' and action = 'insert'");
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.actor_id)).toBe(true);
  });

  test("las anulaciones quedan con el estado anterior y el nuevo", async () => {
    const rows = await db.as<{ old_data: any; new_data: any }>(s.ownerA,
      "select old_data, new_data from public.audit_log where table_name = 'payments' and action = 'update'");
    expect(rows.some((r) => r.old_data.status === "confirmed" && r.new_data.status === "voided" && r.new_data.void_reason)).toBe(true);
  });

  test("no expone el hash de credenciales", async () => {
    const rows = await db.admin<{ new_data: any }>("select new_data from public.audit_log where table_name = 'member_credentials'");
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => !("token_hash" in r.new_data))).toBe(true);
  });
});

describe("vistas de lectura", () => {
  test("un usuario sin gimnasio no ve filas en ninguna vista", async () => {
    for (const v of ["member_overview", "membership_overview", "payment_overview", "access_overview", "charge_balances"]) {
      expect(await db.as(s.stranger, `select * from public.${v}`)).toHaveLength(0);
    }
  });

  test("un profesor ve socios pero sin montos (las vistas respetan su RLS)", async () => {
    const rows = await db.as<{ debt: string; credit: string }>(s.trainerA, "select debt, credit from public.member_overview");
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.debt === "0.00" && r.credit === "0.00")).toBe(true);
    expect(await db.as(s.trainerA, "select * from public.payment_overview")).toHaveLength(0);
  });

  test("anon no puede leer las vistas", async () => {
    await rejects(db.as(null, "select * from public.member_overview"), "permission denied");
  });
});
