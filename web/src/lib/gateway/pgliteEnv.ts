// Entorno equivalente a Supabase sobre PGlite (Postgres real en WASM).
// Lo usan los tests de base de datos (Node) y el modo demo (navegador): las mismas migraciones,
// la misma RLS y las mismas RPC que en producción.
import type { PGlite } from "@electric-sql/pglite";

export const SUPABASE_STUB = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text unique not null);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
`;

/** Aplica el stub y las migraciones (ordenadas por nombre de archivo). */
export async function applyMigrations(pg: PGlite, migrations: Record<string, string>) {
  await pg.exec(SUPABASE_STUB);
  for (const name of Object.keys(migrations).sort()) {
    try {
      await pg.exec(migrations[name]);
    } catch (e) {
      throw new Error(`Migration ${name} failed: ${(e as Error).message}`);
    }
  }
}

/**
 * Ejecuta una consulta como un usuario autenticado (o anon), con RLS activa, dentro de una
 * transacción: igual que PostgREST con el JWT del usuario.
 */
export async function runAs<T>(pg: PGlite, userId: string | null, sql: string, params: unknown[] = []): Promise<T[]> {
  return pg.transaction(async (tx) => {
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [userId ?? ""]);
    await tx.exec(`set local role ${userId ? "authenticated" : "anon"}`);
    return (await tx.query<T>(sql, params)).rows;
  });
}

/** Arma `public.fn(arg => $1, ...)` para llamar una RPC con argumentos con nombre. */
export function rpcCall(fn: string, args: Record<string, unknown>) {
  const names = Object.keys(args);
  if (!/^[a-z_]+$/.test(fn) || names.some((n) => !/^p_[a-z_]+$/.test(n))) throw new Error("invalid rpc name");
  return {
    sql: `public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(", ")})`,
    params: Object.values(args)
  };
}
