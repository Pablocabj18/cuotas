// Tipos del dominio tal como los devuelve la base (vistas y tablas) y el contrato de la capa de datos.
// Los montos llegan como string (numeric de Postgres) y se convierten con toMoney() para no perder precisión.

export type StaffRole = "owner" | "admin" | "cashier" | "receptionist" | "trainer";
export type MemberStatus = "active" | "inactive";
export type Standing = "ok" | "pending" | "overdue" | "no_plan" | "inactive";
export type ProductKind = "membership" | "day_pass" | "week_pass" | "visit_pack" | "custom";
export type DurationUnit = "day" | "week" | "month" | "year";
export type MembershipState = "active" | "upcoming" | "expired" | "exhausted" | "cancelled";
export type PaymentMethod = "cash" | "transfer" | "mercado_pago" | "debit_card" | "credit_card" | "other";
export type Money = string;

export interface Session {
  userId: string;
  email: string;
  demo: boolean;
}

export interface GymSummary {
  id: string;
  name: string;
  slug: string;
  role: StaffRole;
  timezone: string;
  currency: string;
  due_day: number;
  transfer_alias: string | null;
  whatsapp_country_code: string;
}

export interface MemberRow {
  id: string;
  gym_id: string;
  full_name: string;
  document_id: string | null;
  email: string | null;
  phone: string | null;
  birth_date: string | null;
  emergency_contact: string | null;
  notes: string | null;
  status: MemberStatus;
  member_since: string;
  debt: Money;
  overdue_debt: Money;
  credit: Money;
  current_membership_id: string | null;
  current_product_id: string | null;
  current_plan: string | null;
  current_kind: ProductKind | null;
  current_end_date: string | null;
  current_visits_left: number | null;
  last_access_at: string | null;
  standing: Standing;
}

export interface MemberInput {
  full_name: string;
  document_id: string | null;
  email: string | null;
  phone: string | null;
  birth_date: string | null;
  emergency_contact: string | null;
  notes: string | null;
  member_since: string;
}

export interface MemberFilters {
  search?: string;
  standing?: Standing | "all" | "with_debt";
  productId?: string | "all";
}

export interface Product {
  id: string;
  name: string;
  description: string | null;
  kind: ProductKind;
  price: Money;
  duration_unit: DurationUnit;
  duration_count: number;
  visits_included: number | null;
  max_visits_per_day: number | null;
  allowed_weekdays: number[] | null;
  access_start: string | null;
  access_end: string | null;
  auto_renew_default: boolean;
  active: boolean;
}

export interface MembershipRow {
  id: string;
  product_id: string;
  product_name: string;
  kind: ProductKind;
  price: Money;
  start_date: string;
  end_date: string;
  visits_total: number | null;
  visits_used: number;
  visits_left: number | null;
  auto_renew: boolean;
  status: "active" | "cancelled";
  state: MembershipState;
  cancel_reason: string | null;
  cancelled_at: string | null;
  created_at: string;
}

export interface ChargeRow {
  charge_id: string;
  membership_id: string | null;
  description: string;
  period: string | null;
  due_date: string;
  status: "open" | "void";
  base_amount: Money;
  surcharges: Money;
  discounts: Money;
  total: Money;
  paid: Money;
  balance: Money;
  payment_state: "pending" | "partial" | "paid" | "void";
  created_at: string;
}

export interface PaymentRow {
  id: string;
  amount: Money;
  method: PaymentMethod;
  received_at: string;
  receipt_number: number;
  reference: string | null;
  notes: string | null;
  status: "confirmed" | "voided";
  void_reason: string | null;
  voided_at: string | null;
  reconciled_at: string | null;
  allocated: Money;
  unallocated: Money;
}

export interface AccessRow {
  id: string;
  branch_name: string;
  direction: "in" | "out";
  method: "manual" | "qr";
  result: "granted" | "denied";
  reason: string;
  consumed_visit: boolean;
  occurred_at: string;
  membership_name: string | null;
}

export interface SellMembershipInput {
  productId: string;
  startDate: string | null;
  autoRenew: boolean;
  discount: number;
  discountReason: string | null;
  idempotencyKey: string;
}

/** Contrato único: lo implementan el modo demo (PGlite en el navegador) y Supabase. */
export interface Gateway extends OpsGateway {
  readonly mode: "demo" | "supabase";
  getSession(): Promise<Session | null>;
  signIn(email: string, password: string): Promise<Session>;
  signOut(): Promise<void>;

  listMyGyms(): Promise<GymSummary[]>;

  listMembers(gymId: string, filters: MemberFilters): Promise<MemberRow[]>;
  getMember(gymId: string, memberId: string): Promise<MemberRow | null>;
  createMember(gymId: string, input: MemberInput): Promise<string>;
  updateMember(gymId: string, memberId: string, input: MemberInput): Promise<void>;
  setMemberStatus(gymId: string, memberId: string, status: MemberStatus): Promise<void>;

  listMemberships(gymId: string, memberId: string): Promise<MembershipRow[]>;
  listCharges(gymId: string, memberId: string): Promise<ChargeRow[]>;
  listPayments(gymId: string, memberId: string): Promise<PaymentRow[]>;
  listAccess(gymId: string, memberId: string, limit?: number): Promise<AccessRow[]>;

  listProducts(gymId: string): Promise<Product[]>;
  sellMembership(gymId: string, memberId: string, input: SellMembershipInput): Promise<string>;
  cancelMembership(gymId: string, membershipId: string, reason: string): Promise<void>;
}

export interface PaymentInput {
  amount: number;
  method: PaymentMethod;
  chargeIds: string[] | null;
  reference: string | null;
  idempotencyKey: string;
}

export interface PaymentResult {
  payment_id: string;
  receipt_number: number;
  allocated: Money;
  unallocated: Money;
}

export interface AccessResult {
  event_id: string;
  result: "granted" | "denied";
  reason: string;
  member_id: string | null;
  member_name: string | null;
  membership_name: string | null;
  visits_remaining: number | null;
  valid_until: string | null;
  consumed_visit: boolean;
  occurred_at: string;
}

export interface Branch { id: string; name: string; active: boolean }

export interface Dashboard {
  today: string;
  collected_today: number;
  collected_month: number;
  payments_month: number;
  by_method: { method: PaymentMethod; total: number }[];
  debt_total: number;
  overdue_total: number;
  members_active: number;
  members_overdue: number;
  entries_today: number;
  denied_today: number;
}

export interface GymAccessRow extends AccessRow {
  member_id: string | null;
  member_name: string | null;
}

/** Operaciones de caja, recepción y resumen. */
export interface OpsGateway {
  registerPayment(gymId: string, memberId: string, input: PaymentInput): Promise<PaymentResult>;
  listBranches(gymId: string): Promise<Branch[]>;
  checkIn(gymId: string, branchId: string, memberId: string, idempotencyKey: string): Promise<AccessResult>;
  listGymAccess(gymId: string, limit?: number): Promise<GymAccessRow[]>;
  getDashboard(gymId: string): Promise<Dashboard>;
}
