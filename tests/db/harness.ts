// Postgres real (PGlite, WASM) con un entorno equivalente a Supabase (ver web/src/lib/gateway/pgliteEnv.ts):
// roles anon/authenticated/service_role, auth.uid() y los privilegios por defecto que Supabase
// otorga, para que los tests prueben que las migraciones los revocan de verdad.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { SUPABASE_STUB, rpcCall, runAs } from "../../web/src/lib/gateway/pgliteEnv";

const ROOT = join(import.meta.dirname, "..", "..");
const MIGRATIONS = join(ROOT, "supabase", "migrations");

export function readMigrations(): Record<string, string> {
  return Object.fromEntries(readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql"))
    .map((f) => [f, readFileSync(join(MIGRATIONS, f), "utf8")]));
}

export async function createDb(opts: { before?: (db: PGlite) => Promise<void> } = {}): Promise<TestDb> {
  const db = new PGlite();
  await db.exec(SUPABASE_STUB);
  if (opts.before) await opts.before(db);
  const migrations = readMigrations();
  for (const file of Object.keys(migrations).sort()) {
    try {
      await db.exec(migrations[file]);
    } catch (e) {
      throw new Error(`Migration ${file} failed: ${(e as Error).message}`);
    }
  }
  return new TestDb(db);
}

export const legacySchema = () => readFileSync(join(ROOT, "supabase", "legacy", "schema_v1.sql"), "utf8");

export class TestDb {
  constructor(readonly pg: PGlite) {}

  /** Ejecuta como superusuario (equivale al SQL Editor de Supabase). */
  async admin<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await this.pg.query<T>(sql, params)).rows;
  }

  async createUser(email: string): Promise<string> {
    const [u] = await this.admin<{ id: string }>("insert into auth.users (email) values ($1) returning id", [email]);
    return u.id;
  }

  /** Ejecuta una consulta como un usuario autenticado (o anon si userId es null), con RLS activa. */
  as<T = any>(userId: string | null, sql: string, params: unknown[] = []): Promise<T[]> {
    return runAs<T>(this.pg, userId, sql, params);
  }

  /** Llama a una función RPC como lo haría PostgREST. */
  async rpc<T = any>(userId: string | null, fn: string, args: Record<string, unknown>): Promise<T> {
    const { sql, params } = rpcCall(fn, args);
    const rows = await this.as<any>(userId, `select ${sql} as result`, params);
    return rows[0]?.result as T;
  }

  async rpcRows<T = any>(userId: string | null, fn: string, args: Record<string, unknown>): Promise<T[]> {
    const { sql, params } = rpcCall(fn, args);
    return this.as<T>(userId, `select * from ${sql}`, params);
  }
}

export const key = () => randomUUID();

/** Escenario estándar: dos gimnasios independientes con su equipo, un producto mensual y socios. */
export async function seedTwoGyms(db: TestDb) {
  const ownerA = await db.createUser("owner-a@test.local");
  const ownerB = await db.createUser("owner-b@test.local");
  const cashierA = await db.createUser("cashier-a@test.local");
  const receptionA = await db.createUser("reception-a@test.local");
  const trainerA = await db.createUser("trainer-a@test.local");
  const adminA = await db.createUser("admin-a@test.local");
  const stranger = await db.createUser("stranger@test.local"); // autenticado sin gimnasio

  const gymA = await db.rpc<string>(ownerA, "create_gym", { p_name: "Gimnasio A", p_slug: "gym-a" });
  const gymB = await db.rpc<string>(ownerB, "create_gym", { p_name: "Gimnasio B", p_slug: "gym-b" });

  for (const [email, role] of [
    ["cashier-a@test.local", "cashier"], ["reception-a@test.local", "receptionist"],
    ["trainer-a@test.local", "trainer"], ["admin-a@test.local", "admin"]
  ]) {
    await db.rpc(ownerA, "set_staff", { p_gym: gymA, p_email: email, p_role: role });
  }

  const [branchA] = await db.as<{ id: string }>(ownerA, "select id from public.branches where gym_id = $1", [gymA]);
  const [branchB] = await db.as<{ id: string }>(ownerB, "select id from public.branches where gym_id = $1", [gymB]);

  const product = async (owner: string, gym: string, fields: Record<string, unknown>) => {
    const f = { kind: "membership", price: 30000, duration_unit: "month", duration_count: 1, ...fields, gym_id: gym };
    const cols = Object.keys(f);
    const [row] = await db.as<{ id: string }>(owner,
      `insert into public.products (${cols.join(",")}) values (${cols.map((_, i) => `$${i + 1}`).join(",")}) returning id`,
      Object.values(f));
    return row.id;
  };

  const member = async (owner: string, gym: string, name: string) => {
    const [row] = await db.as<{ id: string }>(owner,
      "insert into public.members (gym_id, full_name) values ($1, $2) returning id", [gym, name]);
    return row.id;
  };

  const monthlyA = await product(ownerA, gymA, { name: "Pase libre mensual" });
  const monthlyB = await product(ownerB, gymB, { name: "Mensual B" });
  const memberA = await member(ownerA, gymA, "Lucía Fernández");
  const memberB = await member(ownerB, gymB, "Socio de B");

  return {
    ownerA, ownerB, cashierA, receptionA, trainerA, adminA, stranger,
    gymA, gymB, branchA: branchA.id, branchB: branchB.id,
    monthlyA, monthlyB, memberA, memberB, product, member
  };
}

/** Espera que la promesa falle con un mensaje que contenga `code`. */
export async function rejects(p: Promise<unknown>, code: string | RegExp) {
  try {
    await p;
  } catch (e) {
    const msg = (e as Error).message;
    const ok = typeof code === "string" ? msg.includes(code) : code.test(msg);
    if (!ok) throw new Error(`Expected error matching ${code}, got: ${msg}`);
    return msg;
  }
  throw new Error(`Expected error matching ${code}, but it succeeded`);
}
