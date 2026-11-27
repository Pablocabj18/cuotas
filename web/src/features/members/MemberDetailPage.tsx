import { ArrowLeft, Banknote, MessageCircle, Pencil, Plus, UserMinus, UserPlus } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { Button, cx, EmptyState, ErrorBox, Loading, Pill, Plate, StandingBadge, TabPanel, Tabs, useToast } from "../../components/ui";
import { useApp } from "../../lib/app-context";
import { toAppError } from "../../lib/errors";
import {
  ACCESS_REASON, dateTime, KIND, MEMBERSHIP_STATE, METHOD, money, relativeDay, shortDate, todayISO
} from "../../lib/format";
import type { AccessRow, ChargeRow, MemberRow, MembershipRow, MembershipState, PaymentRow } from "../../lib/gateway/types";
import { can } from "../../lib/permissions";
import { MemberFormDialog } from "./MemberFormDialog";
import { CancelMembershipDialog, SellMembershipDialog } from "./MembershipDialogs";
import { PayDialog } from "../ops/PayDialog";
import { useMember, useMemberHistory, useSetMemberStatus } from "./queries";

const STATE_TONE: Record<MembershipState, "green" | "blue" | "neutral" | "red" | "yellow"> = {
  active: "green", upcoming: "blue", expired: "neutral", exhausted: "yellow", cancelled: "red"
};

function waLink(phone: string, countryCode: string) {
  let d = phone.replace(/\D/g, "");
  if (countryCode && !d.startsWith(countryCode)) d = countryCode + d.replace(/^0/, "");
  return `https://wa.me/${d}`;
}

export function MemberDetailPage() {
  const { id = "" } = useParams();
  const member = useMember(id);

  if (member.isLoading) return <Loading label="Cargando socio…" />;
  if (member.error) return <div className="mx-auto max-w-5xl"><ErrorBox error={member.error} onRetry={() => member.refetch()} /></div>;
  if (!member.data) {
    return (
      <div className="mx-auto max-w-5xl">
        <EmptyState title="No encontramos ese socio" action={<Link className="font-medium text-plate-blue hover:underline" to="/socios">Volver a socios</Link>}>
          Puede que el enlace sea de otro gimnasio o que el socio no exista.
        </EmptyState>
      </div>
    );
  }
  return <MemberDetail member={member.data} />;
}

function MemberDetail({ member: m }: { member: MemberRow }) {
  const { gym } = useApp();
  const history = useMemberHistory(m.id);
  const setStatus = useSetMemberStatus();
  const toast = useToast();
  const [tab, setTab] = useState("resumen");
  const [editing, setEditing] = useState(false);
  const [selling, setSelling] = useState(false);
  const [cancelling, setCancelling] = useState<MembershipRow | null>(null);
  const [paying, setPaying] = useState<{ charge: ChargeRow | null } | null>(null);
  const hasDebt = Number(m.debt) > 0;
  const showMoney = can(gym.role, "money.view");
  const inactive = m.status === "inactive";

  async function toggleStatus() {
    const next = inactive ? "active" : "inactive";
    if (next === "inactive" && !confirm(`¿Dar de baja a ${m.full_name}? No va a poder ingresar ni comprar planes. Su historial se conserva.`)) return;
    try {
      await setStatus.mutateAsync({ id: m.id, status: next });
      toast({ tone: "success", text: next === "inactive" ? `${m.full_name} quedó de baja` : `${m.full_name} reactivado` });
    } catch (ex) {
      toast({ tone: "error", text: toAppError(ex).message });
    }
  }

  const tabs = [
    { value: "resumen", label: "Resumen" },
    { value: "membresias", label: "Membresías", count: history.memberships.data?.length },
    ...(showMoney ? [{ value: "pagos", label: "Cuotas y pagos", count: history.charges.data?.length }] : []),
    { value: "accesos", label: "Accesos", count: history.access.data?.length }
  ];

  return (
    <div className="mx-auto max-w-5xl">
      <Link to="/socios" className="inline-flex items-center gap-1.5 text-sm font-medium text-muted hover:text-ink">
        <ArrowLeft className="size-4" aria-hidden /> Socios
      </Link>

      <header className="mt-4 flex flex-col gap-5 sm:flex-row sm:items-center">
        <Plate name={m.full_name} standing={m.standing} size={76} settle />
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-[32px] font-bold leading-tight">{m.full_name}</h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-muted">
            <StandingBadge standing={m.standing} />
            <span>Socio desde {shortDate(m.member_since)}</span>
            {m.document_id && <span>DNI {m.document_id}</span>}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {showMoney && (
            <Button variant={hasDebt ? "primary" : "secondary"} icon={<Banknote className="size-4" aria-hidden />} onClick={() => setPaying({ charge: null })}>
              Cobrar
            </Button>
          )}
          {can(gym.role, "memberships.sell") && !inactive && (
            <Button variant={hasDebt ? "secondary" : "primary"} icon={<Plus className="size-4" aria-hidden />} onClick={() => setSelling(true)}>Vender plan</Button>
          )}
          {can(gym.role, "members.edit") && (
            <Button icon={<Pencil className="size-4" aria-hidden />} onClick={() => setEditing(true)}>Editar</Button>
          )}
          {can(gym.role, "members.deactivate") && (
            <Button
              variant={inactive ? "secondary" : "danger"}
              loading={setStatus.isPending}
              icon={inactive ? <UserPlus className="size-4" aria-hidden /> : <UserMinus className="size-4" aria-hidden />}
              onClick={toggleStatus}
            >
              {inactive ? "Reactivar" : "Dar de baja"}
            </Button>
          )}
        </div>
      </header>

      <div className="mt-7">
        <Tabs value={tab} onValueChange={setTab} items={tabs}>
          <TabPanel value="resumen" className="pt-6"><Summary m={m} onSell={() => setSelling(true)} /></TabPanel>
          <TabPanel value="membresias" className="pt-6">
            <MembershipList query={history.memberships} onCancel={can(gym.role, "memberships.cancel") ? setCancelling : undefined} />
          </TabPanel>
          {showMoney && <TabPanel value="pagos" className="pt-6"><Money charges={history.charges} payments={history.payments} onPay={(charge) => setPaying({ charge })} /></TabPanel>}
          <TabPanel value="accesos" className="pt-6"><AccessList query={history.access} /></TabPanel>
        </Tabs>
      </div>

      <MemberFormDialog open={editing} onOpenChange={setEditing} member={m} />
      <SellMembershipDialog open={selling} onOpenChange={setSelling} member={m} />
      <CancelMembershipDialog membership={cancelling} onOpenChange={(o) => !o && setCancelling(null)} />
      <PayDialog open={!!paying} onOpenChange={(o) => !o && setPaying(null)} member={m} charge={paying?.charge} />
    </div>
  );
}

// ---------- Resumen ----------
function Fact({ label, children, tone }: { label: string; children: ReactNode; tone?: "red" | "yellow" | "green" }) {
  return (
    <div className="py-3">
      <dt className="text-[13px] text-muted">{label}</dt>
      <dd className={cx("mt-0.5 font-display text-xl font-semibold tabular",
        tone === "red" && "text-plate-red", tone === "yellow" && "text-[#8a5a12]", tone === "green" && "text-plate-green")}>
        {children}
      </dd>
    </div>
  );
}

function Summary({ m, onSell }: { m: MemberRow; onSell: () => void }) {
  const { gym } = useApp();
  const showMoney = can(gym.role, "money.view");
  return (
    <div className="grid gap-8 lg:grid-cols-[1.3fr_1fr]">
      <section aria-labelledby="estado-h">
        <h2 id="estado-h" className="text-lg font-semibold">Estado</h2>
        <dl className="mt-2 grid grid-cols-2 divide-line border-y border-line sm:grid-cols-3 [&>div]:pr-4">
          <Fact label="Plan vigente">{m.current_plan ?? "Ninguno"}</Fact>
          <Fact label={m.current_visits_left !== null ? "Clases disponibles" : "Vence"}>
            {m.current_visits_left !== null ? m.current_visits_left : shortDate(m.current_end_date)}
          </Fact>
          <Fact label="Último ingreso">{relativeDay(m.last_access_at)}</Fact>
          {showMoney && <>
            <Fact label="Deuda total" tone={Number(m.debt) > 0 ? "yellow" : undefined}>{money(m.debt, gym.currency)}</Fact>
            <Fact label="Deuda vencida" tone={Number(m.overdue_debt) > 0 ? "red" : undefined}>{money(m.overdue_debt, gym.currency)}</Fact>
            <Fact label="Saldo a favor" tone={Number(m.credit) > 0 ? "green" : undefined}>{money(m.credit, gym.currency)}</Fact>
          </>}
        </dl>
        {!m.current_plan && m.status === "active" && can(gym.role, "memberships.sell") && (
          <p className="mt-4 text-muted">
            No tiene un plan vigente, así que no puede ingresar.{" "}
            <button type="button" onClick={onSell} className="font-medium text-plate-blue hover:underline">Venderle un plan</button>
          </p>
        )}
      </section>

      <section aria-labelledby="datos-h">
        <h2 id="datos-h" className="text-lg font-semibold">Datos de contacto</h2>
        <dl className="mt-2 divide-y divide-line border-y border-line">
          <Row label="Teléfono">
            {m.phone ? (
              <span className="flex flex-wrap items-center gap-x-3">
                {m.phone}
                <a href={waLink(m.phone, gym.whatsapp_country_code)} target="_blank" rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-sm font-medium text-plate-green hover:underline">
                  <MessageCircle className="size-4" aria-hidden /> WhatsApp
                </a>
              </span>
            ) : "—"}
          </Row>
          <Row label="Email">{m.email ?? "—"}</Row>
          <Row label="Nacimiento">{m.birth_date ? shortDate(m.birth_date) : "—"}</Row>
          <Row label="Emergencia">{m.emergency_contact ?? "—"}</Row>
          <Row label="Observaciones"><span className="whitespace-pre-line">{m.notes ?? "—"}</span></Row>
        </dl>
      </section>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[120px_1fr] gap-3 py-2.5">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

// ---------- Listas ----------
type Q<T> = { data?: T[]; isLoading: boolean; error: unknown; refetch: () => unknown };

function QueryState<T>({ q, empty, children }: { q: Q<T>; empty: string; children: (rows: T[]) => ReactNode }) {
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data?.length) return <EmptyState title={empty} />;
  return <>{children(q.data)}</>;
}

function MembershipList({ query, onCancel }: { query: Q<MembershipRow>; onCancel?: (m: MembershipRow) => void }) {
  const { gym } = useApp();
  return (
    <QueryState q={query} empty="Todavía no compró ningún plan">
      {(rows) => (
        <ol className="divide-y divide-line rounded-[var(--radius-panel)] border border-line bg-surface">
          {rows.map((ms) => (
            <li key={ms.id} className="flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{ms.product_name}</span>
                  <Pill tone={STATE_TONE[ms.state]}>{MEMBERSHIP_STATE[ms.state]}</Pill>
                  {ms.auto_renew && ms.status === "active" && <Pill>Se renueva</Pill>}
                </p>
                <p className="text-sm text-muted">
                  {KIND[ms.kind]} · {shortDate(ms.start_date)} al {shortDate(ms.end_date)}
                  {ms.visits_total !== null && ` · ${ms.visits_used} de ${ms.visits_total} clases usadas`}
                  {can(gym.role, "money.view") && ` · ${money(ms.price, gym.currency)}`}
                </p>
                {ms.cancel_reason && <p className="text-sm text-plate-red">Cancelada: {ms.cancel_reason}</p>}
              </div>
              {onCancel && ms.status === "active" && ms.state !== "expired" && (
                <Button size="sm" variant="ghost" onClick={() => onCancel(ms)}>Cancelar</Button>
              )}
            </li>
          ))}
        </ol>
      )}
    </QueryState>
  );
}

const PAY_STATE: Record<string, { label: string; tone: "green" | "yellow" | "red" | "neutral" }> = {
  paid: { label: "Pagada", tone: "green" }, partial: { label: "Pago parcial", tone: "yellow" },
  pending: { label: "Pendiente", tone: "neutral" }, void: { label: "Anulada", tone: "neutral" }
};

function Money({ charges, payments, onPay }: { charges: Q<ChargeRow>; payments: Q<PaymentRow>; onPay: (c: ChargeRow) => void }) {
  const { gym } = useApp();
  return (
    <div className="grid gap-8 lg:grid-cols-2">
      <section aria-labelledby="cuotas-h">
        <h2 id="cuotas-h" className="mb-3 text-lg font-semibold">Cuotas y cargos</h2>
        <QueryState q={charges} empty="No tiene cuotas generadas">
          {(rows) => (
            <ul className="divide-y divide-line rounded-[var(--radius-panel)] border border-line bg-surface">
              {rows.map((c) => {
                const overdue = c.status === "open" && Number(c.balance) > 0 && c.due_date < todayISO();
                const st = PAY_STATE[c.payment_state];
                return (
                  <li key={c.charge_id} className="px-4 py-3">
                    <div className="flex items-start justify-between gap-3">
                      <p className="min-w-0 font-medium">{c.description}</p>
                      <span className="tabular shrink-0 font-display text-lg font-semibold">{money(c.total, gym.currency)}</span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted">
                      <Pill tone={overdue ? "red" : st.tone}>{overdue ? "Vencida" : st.label}</Pill>
                      <span>Vence {shortDate(c.due_date)}</span>
                      {Number(c.balance) > 0 && c.payment_state !== "pending" && <span>· Falta {money(c.balance, gym.currency)}</span>}
                      {Number(c.discounts) > 0 && <span>· Descuento {money(c.discounts, gym.currency)}</span>}
                      {Number(c.surcharges) > 0 && <span>· Recargo {money(c.surcharges, gym.currency)}</span>}
                      {c.status === "open" && Number(c.balance) > 0 && (
                        <Button size="sm" variant="secondary" className="ml-auto" onClick={() => onPay(c)}>Cobrar esta cuota</Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </QueryState>
      </section>
      <section aria-labelledby="pagos-h">
        <h2 id="pagos-h" className="mb-3 text-lg font-semibold">Pagos recibidos</h2>
        <QueryState q={payments} empty="Todavía no registró pagos">
          {(rows) => (
            <ul className="divide-y divide-line rounded-[var(--radius-panel)] border border-line bg-surface">
              {rows.map((p) => (
                <li key={p.id} className={cx("px-4 py-3", p.status === "voided" && "opacity-70")}>
                  <div className="flex items-start justify-between gap-3">
                    <p className="font-medium">Comprobante {String(p.receipt_number).padStart(6, "0")}</p>
                    <span className={cx("tabular font-display text-lg font-semibold", p.status === "voided" && "line-through")}>{money(p.amount, gym.currency)}</span>
                  </div>
                  <p className="mt-0.5 text-sm text-muted">
                    {dateTime(p.received_at)} · {METHOD[p.method]}
                    {Number(p.unallocated) > 0 && ` · ${money(p.unallocated, gym.currency)} a favor`}
                  </p>
                  {p.status === "voided" && <p className="text-sm text-plate-red">Anulado: {p.void_reason}</p>}
                </li>
              ))}
            </ul>
          )}
        </QueryState>
      </section>
    </div>
  );
}

function AccessList({ query }: { query: Q<AccessRow> }) {
  return (
    <QueryState q={query} empty="Todavía no registró ingresos">
      {(rows) => (
        <ul className="divide-y divide-line rounded-[var(--radius-panel)] border border-line bg-surface">
          {rows.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
              <span className={cx("size-2 rounded-full", a.result === "granted" ? "bg-plate-green" : "bg-plate-red")} aria-hidden />
              <span className="w-40 shrink-0 tabular">{dateTime(a.occurred_at)}</span>
              <span className="font-medium">
                {a.direction === "out" ? "Salida" : a.result === "granted" ? "Entrada" : `Rechazado: ${ACCESS_REASON[a.reason] ?? a.reason}`}
              </span>
              <span className="text-sm text-muted">
                {a.branch_name}{a.membership_name && ` · ${a.membership_name}`}{a.consumed_visit && " · usó 1 clase"}{a.method === "qr" && " · QR"}
              </span>
            </li>
          ))}
        </ul>
      )}
    </QueryState>
  );
}
