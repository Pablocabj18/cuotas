// Gateway del modo demo: Postgres real (PGlite) con las mismas migraciones, RLS y RPC que producción.
// Las consultas corren como el usuario demo con rol `authenticated`, así que la demo respeta
// exactamente los mismos permisos que Supabase.
import type { PGlite } from "@electric-sql/pglite";
import { toAppError } from "../errors";
import { rpcCall, runAs } from "./pgliteEnv";
import type {
  AccessResult, AccessRow, Branch, ChargeRow, Dashboard, Gateway, GymAccessRow, GymSummary, MemberFilters, MemberInput, MemberRow, MembershipRow, PaymentResult,
  PaymentRow, Product, Session
} from "./types";

/** Parsers para que PGlite devuelva lo mismo que PostgREST: fechas como texto, timestamps ISO. */
export const PG_PARSERS = {
  1082: (v: string) => v, // date
  1114: (v: string) => new Date(v + "Z").toISOString(), // timestamp
  1184: (v: string) => new Date(v.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00")).toISOString(), // timestamptz
  1083: (v: string) => v, // time
  20: (v: string) => Number(v) // int8
};

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => "\\" + c);

export function createLocalGateway(pg: PGlite, session: Session): Gateway {
  const q = async <T>(sql: string, params: unknown[] = []): Promise<T[]> => {
    try {
      return await runAs<T>(pg, session.userId, sql, params);
    } catch (e) {
      throw toAppError(e);
    }
  };
  const rpc = async <T>(fn: string, args: Record<string, unknown>): Promise<T> => {
    const { sql, params } = rpcCall(fn, args);
    const rows = await q<{ result: T }>(`select ${sql} as result`, params);
    return rows[0]?.result;
  };

  const memberCols = (i: MemberInput) => [
    i.full_name.trim(), i.document_id, i.email, i.phone, i.birth_date, i.emergency_contact, i.notes, i.member_since
  ];

  return {
    mode: "demo",
    async getSession() { return session; },
    async signIn() { return session; },
    async signOut() {},

    listMyGyms: () => q<GymSummary>(
      `select g.id, g.name, g.slug, s.role, g.timezone, g.currency, g.due_day, g.transfer_alias, g.whatsapp_country_code
       from public.gyms g join public.staff_memberships s on s.gym_id = g.id and s.user_id = auth.uid() and s.active
       order by g.name`),

    listMembers(gymId: string, f: MemberFilters) {
      const search = f.search?.trim() ? `%${escapeLike(f.search.trim())}%` : null;
      const standing = f.standing && f.standing !== "all" ? f.standing : null;
      const product = f.productId && f.productId !== "all" ? f.productId : null;
      return q<MemberRow>(
        `select * from public.member_overview
         where gym_id = $1
           and ($2::text is null or full_name ilike $2 or document_id ilike $2 or phone ilike $2 or email ilike $2)
           and ($3::text is null or ($3 = 'with_debt' and debt > 0) or standing = $3)
           and ($4::uuid is null or current_product_id = $4)
         order by full_name`, [gymId, search, standing, product]);
    },

    async getMember(gymId, memberId) {
      const rows = await q<MemberRow>("select * from public.member_overview where gym_id = $1 and id = $2", [gymId, memberId]);
      return rows[0] ?? null;
    },

    async createMember(gymId, input) {
      const [row] = await q<{ id: string }>(
        `insert into public.members (gym_id, full_name, document_id, email, phone, birth_date, emergency_contact, notes, member_since)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`, [gymId, ...memberCols(input)]);
      return row.id;
    },

    async updateMember(gymId, memberId, input) {
      const rows = await q(
        `update public.members set full_name = $3, document_id = $4, email = $5, phone = $6, birth_date = $7,
           emergency_contact = $8, notes = $9, member_since = $10
         where gym_id = $1 and id = $2 returning id`, [gymId, memberId, ...memberCols(input)]);
      if (!rows.length) throw toAppError(new Error("member_not_found"));
    },

    async setMemberStatus(gymId, memberId, status) {
      const rows = await q("update public.members set status = $3 where gym_id = $1 and id = $2 returning id", [gymId, memberId, status]);
      if (!rows.length) throw toAppError(new Error("member_not_found"));
    },

    listMemberships: (gymId, memberId) => q<MembershipRow>(
      `select * from public.membership_overview where gym_id = $1 and member_id = $2 order by start_date desc, created_at desc`,
      [gymId, memberId]),

    listCharges: (gymId, memberId) => q<ChargeRow>(
      `select * from public.charge_balances where gym_id = $1 and member_id = $2 order by due_date desc, created_at desc`,
      [gymId, memberId]),

    listPayments: (gymId, memberId) => q<PaymentRow>(
      `select * from public.payment_overview where gym_id = $1 and member_id = $2 order by received_at desc`,
      [gymId, memberId]),

    listAccess: (gymId, memberId, limit = 50) => q<AccessRow>(
      `select * from public.access_overview where gym_id = $1 and member_id = $2 order by occurred_at desc limit $3`,
      [gymId, memberId, limit]),

    listProducts: (gymId) => q<Product>(
      `select * from public.products where gym_id = $1 order by active desc, kind, price`, [gymId]),

    sellMembership: (gymId, memberId, i) => rpc<string>("sell_membership", {
      p_gym: gymId, p_member: memberId, p_product: i.productId, p_idempotency_key: i.idempotencyKey,
      p_start: i.startDate, p_auto_renew: i.autoRenew, p_discount: i.discount, p_discount_reason: i.discountReason
    }),

    async cancelMembership(gymId, membershipId, reason) {
      await rpc("cancel_membership", { p_gym: gymId, p_membership: membershipId, p_reason: reason });
    },

    async registerPayment(gymId, memberId, i) {
      const { sql, params } = rpcCall("register_payment", {
        p_gym: gymId, p_member: memberId, p_amount: i.amount, p_method: i.method, p_idempotency_key: i.idempotencyKey,
        p_reference: i.reference, p_charge_ids: i.chargeIds
      });
      const [row] = await q<PaymentResult>(`select * from ${sql}`, params);
      return row;
    },

    listBranches: (gymId) => q<Branch>("select id, name, active from public.branches where gym_id = $1 order by name", [gymId]),

    checkIn: (gymId, branchId, memberId, key) => rpc<AccessResult>("check_in", {
      p_gym: gymId, p_branch: branchId, p_idempotency_key: key, p_member: memberId
    }),

    listGymAccess: (gymId, limit = 30) => q<GymAccessRow>(
      "select * from public.access_overview where gym_id = $1 order by occurred_at desc limit $2", [gymId, limit]),

    async getDashboard(gymId) {
      const d = await rpc<Record<string, unknown>>("gym_dashboard", { p_gym: gymId });
      return normalizeDashboard(d);
    }
  };
}

/** jsonb llega con números como number en PGlite y en PostgREST; se normaliza por las dudas. */
export function normalizeDashboard(d: Record<string, unknown>): Dashboard {
  const n = (k: string) => Number(d[k] ?? 0);
  return {
    today: String(d.today ?? ""),
    collected_today: n("collected_today"), collected_month: n("collected_month"), payments_month: n("payments_month"),
    by_method: ((d.by_method as { method: string; total: unknown }[]) ?? []).map((x) => ({ method: x.method as Dashboard["by_method"][number]["method"], total: Number(x.total) })),
    debt_total: n("debt_total"), overdue_total: n("overdue_total"), members_active: n("members_active"),
    members_overdue: n("members_overdue"), entries_today: n("entries_today"), denied_today: n("denied_today")
  };
}
