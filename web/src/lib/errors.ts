// Manejo centralizado de errores: convierte los códigos estables de la base (RPC, constraints,
// RLS) en mensajes claros para el usuario. Nunca se muestra el texto crudo de Postgres.

export class AppError extends Error {
  constructor(readonly code: string, message: string, readonly cause?: unknown) {
    super(message);
    this.name = "AppError";
  }
}

const MESSAGES: Record<string, string> = {
  not_authenticated: "Tu sesión terminó. Ingresá de nuevo.",
  forbidden: "Tu rol no permite hacer esta operación. Pedile acceso al dueño del gimnasio.",
  invalid_credentials: "El email o la contraseña no coinciden.",
  member_not_found: "No encontramos ese socio en este gimnasio.",
  member_inactive: "El socio está dado de baja. Reactivalo para venderle un plan.",
  product_not_found: "Ese plan no existe o está desactivado.",
  membership_not_found: "No encontramos esa membresía.",
  membership_already_cancelled: "Esa membresía ya estaba cancelada.",
  start_date_too_old: "La fecha de inicio no puede ser de hace más de 60 días.",
  discount_exceeds_total: "El descuento no puede superar el precio.",
  reason_required: "Escribí un motivo (al menos 3 letras).",
  invalid_amount: "Revisá el monto: tiene que ser mayor a cero y con hasta 2 decimales.",
  document_taken: "Ya hay un socio con ese documento.",
  invalid_email: "Revisá el email.",
  validation: "Revisá los datos marcados.",
  network: "No hay conexión con el servidor. Revisá internet y probá de nuevo.",
  unknown: "Algo falló y no se guardó nada. Probá de nuevo."
};

export const messageFor = (code: string) => MESSAGES[code] ?? MESSAGES.unknown;

/** Normaliza cualquier error (PGlite, supabase-js, red) a AppError. */
export function toAppError(e: unknown): AppError {
  if (e instanceof AppError) return e;
  const err = e as { message?: string; code?: string; constraint?: string; details?: string };
  const msg = err?.message ?? "";
  const pgCode = err?.code;

  // Códigos de nuestras RPC: el mensaje ES el código.
  const known = msg.match(/^([a-z_]+)$/)?.[1] ?? msg.match(/^(?:ERROR:\s*)?([a-z_]+)(?::|$)/)?.[1];
  if (known && MESSAGES[known]) return new AppError(known, MESSAGES[known], e);

  if (pgCode === "42501" || /permission denied|row-level security/i.test(msg)) return new AppError("forbidden", MESSAGES.forbidden, e);
  if (pgCode === "23505" && /document/.test(msg + (err.constraint ?? "") + (err.details ?? ""))) {
    return new AppError("document_taken", MESSAGES.document_taken, e);
  }
  if (pgCode === "23514" && /email/.test(msg + (err.constraint ?? ""))) return new AppError("invalid_email", MESSAGES.invalid_email, e);
  if (pgCode === "23514" || pgCode === "22P02") return new AppError("validation", MESSAGES.validation, e);
  if (/Invalid login credentials/i.test(msg)) return new AppError("invalid_credentials", MESSAGES.invalid_credentials, e);
  if (/Failed to fetch|NetworkError/i.test(msg)) return new AppError("network", MESSAGES.network, e);
  return new AppError("unknown", MESSAGES.unknown, e);
}
