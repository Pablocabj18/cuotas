import { Link } from "react-router-dom";
import { cx, EmptyState, ErrorBox, Loading, Plate } from "../../components/ui";
import { useApp } from "../../lib/app-context";
import { METHOD, money } from "../../lib/format";
import { can } from "../../lib/permissions";
import { useMembers } from "../members/queries";
import { useDashboard } from "./queries";

const DAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

function longDate(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  return `${DAYS[date.getDay()]} ${d} de ${MONTHS[m - 1]}`;
}

function Figure({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: "red" }) {
  return (
    <div className="border-t-2 border-ink pt-3">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className={cx("tabular font-display text-[34px] font-bold leading-tight", tone === "red" && "text-plate-red")}>{value}</dd>
      {note && <dd className="text-sm text-muted">{note}</dd>}
    </div>
  );
}

export function DashboardPage() {
  const { gym } = useApp();
  const d = useDashboard();
  const overdue = useMembers({ standing: "overdue" });
  const showMoney = can(gym.role, "money.view");

  if (d.isLoading) return <Loading label="Calculando el resumen…" />;
  if (d.error || !d.data) return <div className="mx-auto max-w-6xl"><ErrorBox error={d.error} onRetry={() => d.refetch()} /></div>;
  const x = d.data;
  const maxMethod = Math.max(1, ...x.by_method.map((m) => m.total));
  const worst = [...(overdue.data ?? [])].sort((a, b) => Number(b.overdue_debt) - Number(a.overdue_debt)).slice(0, 6);

  return (
    <div className="mx-auto max-w-6xl">
      <h1 className="font-display text-[32px] font-bold">Resumen</h1>
      <p className="text-muted first-letter:uppercase">{x.today ? longDate(x.today) : ""}</p>

      <dl className="mt-7 grid grid-cols-2 gap-x-8 gap-y-6 lg:grid-cols-4">
        {showMoney && <Figure label="Cobrado hoy" value={money(x.collected_today, gym.currency)} />}
        {showMoney && <Figure label="Cobrado este mes" value={money(x.collected_month, gym.currency)} note={`${x.payments_month} ${x.payments_month === 1 ? "pago" : "pagos"}`} />}
        {showMoney && <Figure label="Deuda vencida" value={money(x.overdue_total, gym.currency)} tone={x.overdue_total > 0 ? "red" : undefined}
          note={`${x.members_overdue} ${x.members_overdue === 1 ? "socio" : "socios"} · deuda total ${money(x.debt_total, gym.currency)}`} />}
        <Figure label="Entradas hoy" value={String(x.entries_today)}
          note={x.denied_today ? `${x.denied_today} ${x.denied_today === 1 ? "rechazada" : "rechazadas"}` : `${x.members_active} socios activos`} />
      </dl>

      {showMoney && (
        <div className="mt-10 grid gap-10 lg:grid-cols-[1.2fr_1fr]">
          <section aria-labelledby="deben-h">
            <div className="mb-3 flex items-baseline justify-between">
              <h2 id="deben-h" className="text-lg font-semibold">Con deuda vencida</h2>
              {(overdue.data?.length ?? 0) > worst.length && (
                <Link to="/socios?estado=overdue" className="text-sm font-medium text-plate-blue hover:underline">Ver los {overdue.data!.length}</Link>
              )}
            </div>
            {overdue.isLoading ? <Loading /> : worst.length === 0 ? (
              <EmptyState title="Nadie tiene deuda vencida" />
            ) : (
              <ul className="divide-y divide-line rounded-[var(--radius-panel)] border border-line bg-surface">
                {worst.map((m) => (
                  <li key={m.id}>
                    <Link to={`/socios/${m.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-[#f5f8fb]">
                      <Plate name={m.full_name} standing={m.standing} size={36} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{m.full_name}</span>
                        <span className="block truncate text-sm text-muted">{m.phone ?? "Sin teléfono"}</span>
                      </span>
                      <span className="tabular font-medium text-plate-red">{money(m.overdue_debt, gym.currency)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="medios-h">
            <h2 id="medios-h" className="mb-3 text-lg font-semibold">Cobros del mes por medio de pago</h2>
            {x.by_method.length === 0 ? <EmptyState title="Todavía no hay cobros este mes" /> : (
              <ul className="flex flex-col gap-3">
                {x.by_method.map((m) => (
                  <li key={m.method}>
                    <div className="flex justify-between text-[15px]">
                      <span>{METHOD[m.method]}</span>
                      <span className="tabular font-medium">{money(m.total, gym.currency)}</span>
                    </div>
                    <div className="mt-1 h-2 rounded-full bg-[#e3e8ed]" aria-hidden>
                      <div className="h-2 rounded-full bg-plate-blue" style={{ width: `${(m.total / maxMethod) * 100}%` }} />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
