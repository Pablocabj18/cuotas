// Validación del formulario de socio. Refleja los constraints de la base para avisar antes de enviar;
// la base vuelve a validar todo.
import { z } from "zod";
import type { MemberInput, MemberRow } from "../../lib/gateway/types";
import { todayISO } from "../../lib/format";

const optional = (max: number, msg: string) =>
  z.string().trim().max(max, msg).transform((v) => (v === "" ? null : v));

export const memberSchema = z.object({
  full_name: z.string().trim().min(2, "Escribí nombre y apellido.").max(120, "Máximo 120 caracteres."),
  document_id: z.string().trim().transform((v) => v.replace(/[.\s]/g, ""))
    .refine((v) => v === "" || /^[A-Za-z0-9-]{3,20}$/.test(v), "Documento: entre 3 y 20 letras o números.")
    .transform((v) => (v === "" ? null : v)),
  email: z.string().trim().toLowerCase()
    .refine((v) => v === "" || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v), "Revisá el email.")
    .transform((v) => (v === "" ? null : v)),
  phone: optional(30, "Máximo 30 caracteres."),
  birth_date: z.string().refine((v) => v === "" || (v > "1900-01-01" && v <= todayISO()), "Revisá la fecha.")
    .transform((v) => (v === "" ? null : v)),
  emergency_contact: optional(160, "Máximo 160 caracteres."),
  notes: optional(1000, "Máximo 1000 caracteres."),
  member_since: z.string().min(1, "Poné la fecha de ingreso.")
});

export type MemberFormValues = z.input<typeof memberSchema>;
export type MemberFormErrors = Partial<Record<keyof MemberFormValues, string>>;

export const emptyForm = (): MemberFormValues => ({
  full_name: "", document_id: "", email: "", phone: "", birth_date: "", emergency_contact: "", notes: "", member_since: todayISO()
});

export const toForm = (m: MemberRow): MemberFormValues => ({
  full_name: m.full_name, document_id: m.document_id ?? "", email: m.email ?? "", phone: m.phone ?? "",
  birth_date: m.birth_date ?? "", emergency_contact: m.emergency_contact ?? "", notes: m.notes ?? "", member_since: m.member_since
});

export function parseMember(values: MemberFormValues): { ok: true; data: MemberInput } | { ok: false; errors: MemberFormErrors } {
  const r = memberSchema.safeParse(values);
  if (r.success) return { ok: true, data: r.data };
  const errors: MemberFormErrors = {};
  for (const issue of r.error.issues) {
    const k = issue.path[0] as keyof MemberFormValues;
    errors[k] ??= issue.message;
  }
  return { ok: false, errors };
}
