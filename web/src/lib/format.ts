// Formatos y textos visibles. Un solo lugar para el vocabulario de la interfaz.
import type { DurationUnit, MembershipState, PaymentMethod, Product, ProductKind, StaffRole, Standing } from "./gateway/types";

/** Los montos llegan como texto ("32000.00"): se formatean sin pasar por float para sumar. */
export function money(value: string | number | null | undefined, currency = "ARS"): string {
  const n = Number(value ?? 0);
  return new Intl.NumberFormat("es-AR", {
    style: "currency", currency, minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2
  }).format(n);
}

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

/** "2026-11-27" → "27 nov 2026" (o "27 nov" si es el año en curso). */
export function shortDate(iso: string | null | undefined, today = new Date()): string {
  if (!iso) return "—";
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return `${d} ${MONTHS[m - 1]}${y !== today.getFullYear() ? " " + y : ""}`;
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return `${shortDate(day)}, ${d.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" })}`;
}

/** "hoy", "ayer", "hace 5 días", "hace 3 meses". */
export function relativeDay(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return "Nunca";
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((start(now) - start(new Date(iso))) / 86_400_000);
  if (days <= 0) return "Hoy";
  if (days === 1) return "Ayer";
  if (days < 45) return `Hace ${days} días`;
  const months = Math.round(days / 30);
  return months < 12 ? `Hace ${months} meses` : `Hace ${Math.round(months / 12)} años`;
}

export function todayISO(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase() || "?";
}

export const STANDING: Record<Standing, { label: string; hint: string }> = {
  ok: { label: "Al día", hint: "Plan vigente y sin deuda" },
  pending: { label: "Debe", hint: "Tiene deuda que todavía no venció" },
  overdue: { label: "Vencida", hint: "Tiene deuda vencida" },
  no_plan: { label: "Sin plan", hint: "No tiene un plan vigente" },
  inactive: { label: "De baja", hint: "No aparece en cobros ni puede ingresar" }
};

export const MEMBERSHIP_STATE: Record<MembershipState, string> = {
  active: "Vigente", upcoming: "Empieza pronto", expired: "Vencida", exhausted: "Sin ingresos", cancelled: "Cancelada"
};

export const KIND: Record<ProductKind, string> = {
  membership: "Plan", day_pass: "Pase diario", week_pass: "Pase semanal", visit_pack: "Pack de clases", custom: "Personalizado"
};

export const METHOD: Record<PaymentMethod, string> = {
  cash: "Efectivo", transfer: "Transferencia", mercado_pago: "Mercado Pago",
  debit_card: "Débito", credit_card: "Crédito", other: "Otro"
};

export const ROLE: Record<StaffRole, string> = {
  owner: "Dueño", admin: "Administración", cashier: "Caja", receptionist: "Recepción", trainer: "Profesor"
};

export const ACCESS_REASON: Record<string, string> = {
  ok: "Ingreso registrado",
  member_inactive: "Socio dado de baja",
  duplicate_entry: "Ya había ingresado recién",
  no_membership: "Sin plan",
  membership_expired: "Plan vencido",
  membership_not_started: "El plan todavía no empezó",
  branch_not_allowed: "Plan no válido en esta sede",
  outside_schedule: "Fuera del horario del plan",
  no_visits_left: "Sin clases disponibles",
  daily_limit_reached: "Ya usó el ingreso de hoy",
  overdue_debt: "Deuda vencida",
  invalid_credential: "QR inválido o revocado"
};

const UNIT: Record<DurationUnit, [string, string]> = {
  day: ["día", "días"], week: ["semana", "semanas"], month: ["mes", "meses"], year: ["año", "años"]
};

/** "1 mes", "3 meses · 8 clases", "Lun a vie, 07:00 a 12:00". */
export function productSummary(p: Pick<Product, "duration_unit" | "duration_count" | "visits_included" | "allowed_weekdays" | "access_start" | "access_end">): string {
  const parts = [`${p.duration_count} ${UNIT[p.duration_unit][p.duration_count === 1 ? 0 : 1]}`];
  if (p.visits_included) parts.push(`${p.visits_included} clases`);
  if (p.allowed_weekdays && p.allowed_weekdays.length < 7) parts.push(weekdays(p.allowed_weekdays));
  if (p.access_start && p.access_end) parts.push(`${p.access_start.slice(0, 5)} a ${p.access_end.slice(0, 5)}`);
  return parts.join(", ");
}

const DAY = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
export function weekdays(days: number[]): string {
  const s = [...days].sort((a, b) => a - b);
  const contiguous = s.every((d, i) => i === 0 || d === s[i - 1] + 1);
  if (contiguous && s.length > 2) return `${DAY[s[0]]} a ${DAY[s[s.length - 1]]}`;
  return s.map((d) => DAY[d]).join(", ");
}
