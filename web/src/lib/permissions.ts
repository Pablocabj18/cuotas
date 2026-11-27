// Qué acciones mostrar según el rol. Es sólo para no ofrecer botones que van a fallar:
// la autorización real la hace la base de datos (RLS + RPC) y está cubierta por tests de seguridad.
import type { StaffRole } from "./gateway/types";

export type Action =
  | "members.edit" | "members.deactivate" | "money.view"
  | "memberships.sell" | "memberships.cancel" | "catalog.manage" | "audit.view";

const RULES: Record<Action, StaffRole[]> = {
  "members.edit": ["owner", "admin", "cashier", "receptionist"],
  "members.deactivate": ["owner", "admin", "cashier", "receptionist"],
  "money.view": ["owner", "admin", "cashier", "receptionist"],
  "memberships.sell": ["owner", "admin", "cashier", "receptionist"],
  "memberships.cancel": ["owner", "admin"],
  "catalog.manage": ["owner", "admin"],
  "audit.view": ["owner", "admin"]
};

export const can = (role: StaffRole | undefined, action: Action) => !!role && RULES[action].includes(role);
