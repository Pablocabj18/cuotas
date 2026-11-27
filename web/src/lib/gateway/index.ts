// Elige la capa de datos: Supabase si está configurado, si no el modo demo en el navegador.
// La anon key de Supabase es pública por diseño; nunca se configura acá una service role key.
import type { Gateway } from "./types";

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

if (anonKey && /service_role/.test(atobSafe(anonKey.split(".")[1] ?? ""))) {
  throw new Error("VITE_SUPABASE_ANON_KEY contiene una service role key. Usá la anon key pública.");
}

function atobSafe(s: string) {
  try {
    return atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  } catch {
    return "";
  }
}

export const isDemo = !(url && anonKey);

let gatewayPromise: Promise<Gateway> | null = null;

export function getGateway(): Promise<Gateway> {
  gatewayPromise ??= isDemo
    ? import("./demo").then((m) => m.bootDemo())
    : import("./supabase").then((m) => m.createSupabaseGateway(url!, anonKey!));
  return gatewayPromise;
}

export function resetGatewayCache() {
  gatewayPromise = null;
}
