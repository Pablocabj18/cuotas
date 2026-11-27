// Integración de la capa de datos del frontend (modo demo) contra las migraciones reales.
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, test } from "vitest";
import { seedDemo } from "../../web/src/lib/gateway/demoSeed";
import { createLocalGateway, PG_PARSERS } from "../../web/src/lib/gateway/local";
import { applyMigrations, runAs } from "../../web/src/lib/gateway/pgliteEnv";
import type { Gateway, MemberInput } from "../../web/src/lib/gateway/types";
import { AppError } from "../../web/src/lib/errors";
import { readMigrations } from "../db/harness";

let pg: PGlite;
let gw: Gateway;
let gymId: string;
let otherGymMember: string;

const input = (o: Partial<MemberInput> = {}): MemberInput => ({
  full_name: "Nuevo Socio", document_id: null, email: null, phone: null, birth_date: null,
  emergency_contact: null, notes: null, member_since: "2026-11-01", ...o
});

beforeAll(async () => {
  pg = await PGlite.create({ parsers: PG_PARSERS });
  await applyMigrations(pg, readMigrations());
  const seeded = await seedDemo(pg);
  gymId = seeded.gymId;
  gw = createLocalGateway(pg, { userId: seeded.userId, email: "demo", demo: true });

  // Otro gimnasio con otro dueño, para probar aislamiento desde la capa de datos.
  const [{ id: other }] = (await pg.query<{ id: string }>("insert into auth.users (email) values ('otro@x.y') returning id")).rows;
  const [{ g }] = await runAs<{ g: string }>(pg, other, "select public.create_gym('Otro', 'otro-gym') as g");
  [{ id: otherGymMember }] = await runAs<{ id: string }>(pg, other,
    "insert into public.members (gym_id, full_name) values ($1, 'Ajeno') returning id", [g]);
});

describe("datos de la demo", () => {
  test("el usuario demo ve sólo su gimnasio, como owner", async () => {
    const gyms = await gw.listMyGyms();
    expect(gyms.map((g) => [g.name, g.role])).toEqual([["Gimnasio Demo", "owner"]]);
  });

  test("hay socios en todos los estados", async () => {
    const rows = await gw.listMembers(gymId, {});
    expect(rows).toHaveLength(14);
    expect(new Set(rows.map((r) => r.standing))).toEqual(new Set(["ok", "pending", "overdue", "no_plan", "inactive"]));
  });

  test("las fechas llegan como texto ISO, igual que desde Supabase", async () => {
    const [m] = await gw.listMembers(gymId, { search: "Lucía" });
    expect(m.member_since).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(m.last_access_at).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    expect(typeof m.debt).toBe("string");
  });
});

describe("listado y filtros", () => {
  test("busca por nombre, documento y teléfono", async () => {
    expect((await gw.listMembers(gymId, { search: "fernán" })).map((m) => m.full_name)).toEqual(["Lucía Fernández"]);
    expect((await gw.listMembers(gymId, { search: "28444" })).map((m) => m.full_name)).toEqual(["Martín Gómez"]);
    expect((await gw.listMembers(gymId, { search: "6677 8899" })).map((m) => m.full_name)).toEqual(["Micaela Benítez"]);
  });

  test("los comodines de LIKE se tratan como texto", async () => {
    expect(await gw.listMembers(gymId, { search: "%" })).toHaveLength(0);
    expect(await gw.listMembers(gymId, { search: "_" })).toHaveLength(0);
  });

  test("filtra por estado y por deuda", async () => {
    const overdue = await gw.listMembers(gymId, { standing: "overdue" });
    expect(overdue.length).toBeGreaterThan(0);
    expect(overdue.every((m) => Number(m.overdue_debt) > 0)).toBe(true);
    const withDebt = await gw.listMembers(gymId, { standing: "with_debt" });
    expect(withDebt.every((m) => Number(m.debt) > 0)).toBe(true);
    expect(withDebt.length).toBeGreaterThanOrEqual(overdue.length);
  });

  test("filtra por plan vigente", async () => {
    const products = await gw.listProducts(gymId);
    const pack = products.find((p) => p.kind === "visit_pack")!;
    const rows = await gw.listMembers(gymId, { productId: pack.id });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.current_plan === pack.name && r.current_visits_left !== null)).toBe(true);
  });
});

describe("alta, edición y baja", () => {
  test("alta y edición", async () => {
    const id = await gw.createMember(gymId, input({ full_name: "  Ana Prueba ", document_id: "99888777", email: "ana@mail.com" }));
    expect((await gw.getMember(gymId, id))?.full_name).toBe("Ana Prueba");
    await gw.updateMember(gymId, id, input({ full_name: "Ana Prueba Editada", document_id: "99888777", notes: "Lesión de rodilla" }));
    const m = await gw.getMember(gymId, id);
    expect([m?.full_name, m?.notes, m?.standing]).toEqual(["Ana Prueba Editada", "Lesión de rodilla", "no_plan"]);
  });

  test("documento repetido: error claro", async () => {
    await expect(gw.createMember(gymId, input({ document_id: "32111222" }))).rejects.toMatchObject({ code: "document_taken" });
  });

  test("email inválido lo rechaza la base", async () => {
    await expect(gw.createMember(gymId, input({ email: "no-es-email" }))).rejects.toMatchObject({ code: "invalid_email" });
  });

  test("baja y reactivación", async () => {
    const id = await gw.createMember(gymId, input({ full_name: "Para Baja" }));
    await gw.setMemberStatus(gymId, id, "inactive");
    expect((await gw.getMember(gymId, id))?.standing).toBe("inactive");
    await gw.setMemberStatus(gymId, id, "active");
    expect((await gw.getMember(gymId, id))?.standing).toBe("no_plan");
  });

  test("un socio de otro gimnasio no se puede leer ni editar (IDOR)", async () => {
    expect(await gw.getMember(gymId, otherGymMember)).toBeNull();
    await expect(gw.updateMember(gymId, otherGymMember, input())).rejects.toMatchObject({ code: "member_not_found" });
    await expect(gw.setMemberStatus(gymId, otherGymMember, "inactive")).rejects.toBeInstanceOf(AppError);
  });
});

describe("membresías desde la ficha", () => {
  test("vender, ver historiales y cancelar", async () => {
    const id = await gw.createMember(gymId, input({ full_name: "Comprador" }));
    const products = await gw.listProducts(gymId);
    const mensual = products.find((p) => p.name === "Pase libre mensual")!;
    const key = crypto.randomUUID();
    const sale = { productId: mensual.id, startDate: null, autoRenew: true, discount: 2000, discountReason: "promo amigo", idempotencyKey: key };
    const ms = await gw.sellMembership(gymId, id, sale);
    expect(await gw.sellMembership(gymId, id, sale)).toBe(ms); // doble click: no duplica

    const [membership] = await gw.listMemberships(gymId, id);
    expect([membership.state, membership.price, membership.auto_renew]).toEqual(["active", "32000.00", true]);
    const [charge] = await gw.listCharges(gymId, id);
    expect([charge.total, charge.payment_state]).toEqual(["30000.00", "pending"]);
    expect((await gw.getMember(gymId, id))?.standing).toBe("pending");

    await expect(gw.cancelMembership(gymId, ms, "")).rejects.toMatchObject({ code: "reason_required" });
    await gw.cancelMembership(gymId, ms, "Se arrepintió");
    expect((await gw.listMemberships(gymId, id))[0]).toMatchObject({ state: "cancelled", cancel_reason: "Se arrepintió" });
  });

  test("historial de pagos y accesos", async () => {
    const [lucia] = await gw.listMembers(gymId, { search: "Lucía" });
    const payments = await gw.listPayments(gymId, lucia.id);
    expect(payments[0]).toMatchObject({ status: "confirmed", amount: "32000.00", unallocated: "0.00" });
    expect(typeof payments[0].receipt_number).toBe("number");
    const access = await gw.listAccess(gymId, lucia.id);
    expect(access[0]).toMatchObject({ result: "granted", branch_name: "Sede principal", membership_name: "Pase libre mensual" });
  });

  test("no vende a un socio de baja", async () => {
    const id = await gw.createMember(gymId, input({ full_name: "Inactivo" }));
    await gw.setMemberStatus(gymId, id, "inactive");
    const [p] = await gw.listProducts(gymId);
    await expect(gw.sellMembership(gymId, id, {
      productId: p.id, startDate: null, autoRenew: false, discount: 0, discountReason: null, idempotencyKey: crypto.randomUUID()
    })).rejects.toMatchObject({ code: "member_inactive" });
  });
});

describe("caja, recepción y resumen", () => {
  test("cobrar baja la deuda; lo que sobra queda a favor", async () => {
    const [valen] = await gw.listMembers(gymId, { search: "Valentina" });
    expect(valen.debt).toBe("32000.00");
    const r = await gw.registerPayment(gymId, valen.id, { amount: 40000, method: "transfer", chargeIds: null, reference: "op 123", idempotencyKey: crypto.randomUUID() });
    expect([r.allocated, r.unallocated]).toEqual(["32000.00", "8000.00"]);
    expect(typeof r.receipt_number).toBe("number");
    const after = await gw.getMember(gymId, valen.id);
    expect([after?.debt, after?.credit, after?.standing]).toEqual(["0.00", "8000.00", "ok"]);
  });

  test("monto inválido: error claro", async () => {
    const [m] = await gw.listMembers(gymId, { search: "Sofía" });
    await expect(gw.registerPayment(gymId, m.id, { amount: 0, method: "cash", chargeIds: null, reference: null, idempotencyKey: crypto.randomUUID() }))
      .rejects.toMatchObject({ code: "invalid_amount" });
  });

  test("entrada aceptada y rechazada con motivo", async () => {
    const [branch] = await gw.listBranches(gymId);
    const [ok] = await gw.listMembers(gymId, { search: "Joaquín" });
    const r = await gw.checkIn(gymId, branch.id, ok.id, crypto.randomUUID());
    expect(r).toMatchObject({ result: "granted", member_name: "Joaquín Medina" });
    const [none] = await gw.listMembers(gymId, { search: "Julieta" });
    const d = await gw.checkIn(gymId, branch.id, none.id, crypto.randomUUID());
    expect(d).toMatchObject({ result: "denied", reason: "no_membership" });
    const recent = await gw.listGymAccess(gymId, 5);
    expect(recent.slice(0, 2).map((a) => a.member_name).sort()).toEqual(["Joaquín Medina", "Julieta Rojas"]);
  });

  test("resumen con números coherentes", async () => {
    const d = await gw.getDashboard(gymId);
    expect(d.collected_today).toBeGreaterThan(0);
    expect(d.collected_month).toBeGreaterThanOrEqual(d.collected_today);
    expect(d.by_method.reduce((s, x) => s + x.total, 0)).toBeCloseTo(d.collected_month);
    expect(d.entries_today).toBeGreaterThanOrEqual(1);
    expect(d.denied_today).toBeGreaterThanOrEqual(1);
    const members = await gw.listMembers(gymId, {});
    expect(d.members_active).toBe(members.filter((m) => m.status === "active").length);
    expect(d.overdue_total).toBeCloseTo(members.reduce((s, m) => s + Number(m.overdue_debt), 0));
  });

  test("el resumen de otro gimnasio sale vacío", async () => {
    const [{ id: other }] = (await pg.query<{ id: string }>("insert into auth.users (email) values ('otro2@x.y') returning id")).rows;
    const [{ g }] = await runAs<{ g: string }>(pg, other, "select public.create_gym('Otro 2', 'otro-gym-2') as g");
    const d = await gw.getDashboard(g);
    expect([d.collected_month, d.members_active, d.debt_total]).toEqual([0, 0, 0]);
  });
});
