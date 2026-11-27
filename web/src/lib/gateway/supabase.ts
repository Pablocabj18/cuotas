// Gateway de producción: Supabase. Sólo usa la anon key; la autorización la hace la base (RLS + RPC).
// Lee de las mismas vistas que el modo demo, así que el comportamiento es idéntico.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { AppError, toAppError } from "../errors";
import { normalizeDashboard } from "./local";
import type { Gateway, GymSummary, MemberInput, MemberRow, PaymentResult, Session } from "./types";

type Result = { data: unknown; error: unknown };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function check<T = any>(p: PromiseLike<Result>): Promise<T> {
  let r: Result;
  try {
    r = await p;
  } catch (e) {
    throw toAppError(e);
  }
  if (r.error) throw toAppError(r.error);
  return r.data as T;
}

/** PostgREST usa `,()` como sintaxis de filtros: se quitan de la búsqueda para evitar inyección de filtros. */
export const sanitizeSearch = (s: string) => s.replace(/[,()*%\\:."']/g, " ").trim().slice(0, 60);

export function createSupabaseGateway(url: string, anonKey: string): Gateway {
  const db: SupabaseClient = createClient(url, anonKey, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: "cuotas.auth" }
  });

  const toSession = (u: { id: string; email?: string } | null | undefined): Session | null =>
    u ? { userId: u.id, email: u.email ?? "", demo: false } : null;

  const memberRow = (gymId: string, i: MemberInput) => ({
    gym_id: gymId, full_name: i.full_name.trim(), document_id: i.document_id, email: i.email, phone: i.phone,
    birth_date: i.birth_date, emergency_contact: i.emergency_contact, notes: i.notes, member_since: i.member_since
  });

  return {
    mode: "supabase",
    async getSession() {
      const { data } = await db.auth.getSession();
      return toSession(data.session?.user);
    },
    async signIn(email, password) {
      const data = await check<{ user: { id: string; email?: string } | null }>(db.auth.signInWithPassword({ email, password }));
      const s = toSession(data.user);
      if (!s) throw new AppError("invalid_credentials", "El email o la contraseña no coinciden.");
      return s;
    },
    async signOut() {
      await db.auth.signOut();
    },

    async listMyGyms() {
      const { data: auth } = await db.auth.getUser();
      if (!auth.user) return [];
      const rows = await check(db.from("staff_memberships")
        .select("role, gyms!inner(id, name, slug, timezone, currency, due_day, transfer_alias, whatsapp_country_code)")
        .eq("user_id", auth.user.id).eq("active", true));
      return (rows as any[]).map((r) => ({ ...r.gyms, role: r.role }) as GymSummary)
        .sort((a, b) => a.name.localeCompare(b.name, "es"));
    },

    async listMembers(gymId, f) {
      let query = db.from("member_overview").select("*").eq("gym_id", gymId).order("full_name");
      const s = f.search ? sanitizeSearch(f.search) : "";
      if (s) query = query.or(["full_name", "document_id", "phone", "email"].map((c) => `${c}.ilike.*${s}*`).join(","));
      if (f.standing === "with_debt") query = query.gt("debt", 0);
      else if (f.standing && f.standing !== "all") query = query.eq("standing", f.standing);
      if (f.productId && f.productId !== "all") query = query.eq("current_product_id", f.productId);
      return check(query) as Promise<MemberRow[]>;
    },

    async getMember(gymId, memberId) {
      return check(db.from("member_overview").select("*").eq("gym_id", gymId).eq("id", memberId).maybeSingle());
    },

    async createMember(gymId, input) {
      const row = await check<{ id: string }>(db.from("members").insert(memberRow(gymId, input)).select("id").single());
      return row.id;
    },

    async updateMember(gymId, memberId, input) {
      const { gym_id: _ignored, ...changes } = memberRow(gymId, input);
      const rows = await check(db.from("members").update(changes).eq("gym_id", gymId).eq("id", memberId).select("id"));
      if (!(rows as unknown[]).length) throw toAppError(new Error("member_not_found"));
    },

    async setMemberStatus(gymId, memberId, status) {
      const rows = await check(db.from("members").update({ status }).eq("gym_id", gymId).eq("id", memberId).select("id"));
      if (!(rows as unknown[]).length) throw toAppError(new Error("member_not_found"));
    },

    listMemberships: (gymId, memberId) => check(db.from("membership_overview").select("*")
      .eq("gym_id", gymId).eq("member_id", memberId).order("start_date", { ascending: false }).order("created_at", { ascending: false })),

    listCharges: (gymId, memberId) => check(db.from("charge_balances").select("*")
      .eq("gym_id", gymId).eq("member_id", memberId).order("due_date", { ascending: false })),

    listPayments: (gymId, memberId) => check(db.from("payment_overview").select("*")
      .eq("gym_id", gymId).eq("member_id", memberId).order("received_at", { ascending: false })),

    listAccess: (gymId, memberId, limit = 50) => check(db.from("access_overview").select("*")
      .eq("gym_id", gymId).eq("member_id", memberId).order("occurred_at", { ascending: false }).limit(limit)),

    listProducts: (gymId) => check(db.from("products").select("*").eq("gym_id", gymId)
      .order("active", { ascending: false }).order("kind").order("price")),

    sellMembership: (gymId, memberId, i) => check(db.rpc("sell_membership", {
      p_gym: gymId, p_member: memberId, p_product: i.productId, p_idempotency_key: i.idempotencyKey,
      p_start: i.startDate, p_auto_renew: i.autoRenew, p_discount: i.discount, p_discount_reason: i.discountReason
    })) as Promise<string>,

    async cancelMembership(gymId, membershipId, reason) {
      await check(db.rpc("cancel_membership", { p_gym: gymId, p_membership: membershipId, p_reason: reason }));
    },

    async registerPayment(gymId, memberId, i) {
      const rows = await check<PaymentResult[]>(db.rpc("register_payment", {
        p_gym: gymId, p_member: memberId, p_amount: i.amount, p_method: i.method, p_idempotency_key: i.idempotencyKey,
        p_reference: i.reference, p_charge_ids: i.chargeIds
      }));
      return rows[0];
    },

    listBranches: (gymId) => check(db.from("branches").select("id, name, active").eq("gym_id", gymId).order("name")),

    checkIn: (gymId, branchId, memberId, key) => check(db.rpc("check_in", {
      p_gym: gymId, p_branch: branchId, p_idempotency_key: key, p_member: memberId
    })),

    listGymAccess: (gymId, limit = 30) => check(db.from("access_overview").select("*").eq("gym_id", gymId)
      .order("occurred_at", { ascending: false }).limit(limit)),

    async getDashboard(gymId) {
      return normalizeDashboard(await check(db.rpc("gym_dashboard", { p_gym: gymId })));
    }
  };
}
