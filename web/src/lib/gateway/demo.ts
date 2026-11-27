// Arranque del modo demo en el navegador: Postgres en WASM guardado en IndexedDB.
// La primera vez aplica las migraciones y carga datos de ejemplo; después reutiliza la base.
import { PGlite } from "@electric-sql/pglite";
import { DEMO_EMAIL, seedDemo } from "./demoSeed";
import { createLocalGateway, PG_PARSERS } from "./local";
import { applyMigrations } from "./pgliteEnv";
import type { Gateway } from "./types";

const rawMigrations = import.meta.glob("../../../../supabase/migrations/*.sql", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const migrations = Object.fromEntries(Object.entries(rawMigrations).map(([path, sql]) => [path.split("/").pop()!, sql]));

// La versión cambia cuando cambian las migraciones: la demo se regenera sola.
const SCHEMA_VERSION = (() => {
  let h = 5381;
  for (const name of Object.keys(migrations).sort()) {
    for (const ch of name + migrations[name]) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0;
  }
  return h.toString(36);
})();
const DB_NAME = "cuotas-demo";
const VERSION_KEY = "cuotas.demo.version";

export async function bootDemo(): Promise<Gateway> {
  let pg: PGlite;
  if (localStorage.getItem(VERSION_KEY) === SCHEMA_VERSION) {
    pg = await PGlite.create(`idb://${DB_NAME}`, { parsers: PG_PARSERS });
  } else {
    // Se arma en memoria (rápido) y se guarda en IndexedDB de una sola vez.
    await deleteDemoDatabase();
    const mem = await PGlite.create();
    await applyMigrations(mem, migrations);
    await seedDemo(mem);
    const dump = await mem.dumpDataDir("none");
    await mem.close();
    pg = await PGlite.create(`idb://${DB_NAME}`, { parsers: PG_PARSERS, loadDataDir: dump });
    localStorage.setItem(VERSION_KEY, SCHEMA_VERSION);
  }
  const [user] = (await pg.query<{ id: string }>("select id from auth.users where email = $1", [DEMO_EMAIL])).rows;
  return createLocalGateway(pg, { userId: user.id, email: DEMO_EMAIL, demo: true });
}

export async function resetDemo() {
  localStorage.removeItem(VERSION_KEY);
  await deleteDemoDatabase();
  location.reload();
}

function deleteDemoDatabase() {
  return new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(`/pglite/${DB_NAME}`);
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
}
