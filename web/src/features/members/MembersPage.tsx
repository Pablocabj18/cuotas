import { Plus, Search } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Button, cx, EmptyState, ErrorBox, Loading, Plate, Select, StandingBadge } from "../../components/ui";
import { useApp } from "../../lib/app-context";
import { money, relativeDay, shortDate } from "../../lib/format";
import type { MemberFilters, MemberRow, Standing } from "../../lib/gateway/types";
import { can } from "../../lib/permissions";
import { MemberFormDialog } from "./MemberFormDialog";
import { useMembers, useProducts } from "./queries";

type StandingFilter = NonNullable<MemberFilters["standing"]>;
const STANDING_FILTERS: { value: StandingFilter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "ok", label: "Al día" },
  { value: "with_debt", label: "Con deuda" },
  { value: "overdue", label: "Vencidos" },
  { value: "no_plan", label: "Sin plan" },
  { value: "inactive", label: "De baja" }
];

function planLine(m: MemberRow) {
  if (!m.current_plan) return <span className="text-muted">Sin plan vigente</span>;
  const detail = m.current_visits_left !== null
    ? `${m.current_visits_left} ${m.current_visits_left === 1 ? "clase" : "clases"} · hasta ${shortDate(m.current_end_date)}`
    : `Vence ${shortDate(m.current_end_date)}`;
  return (<>
    <span className="block truncate">{m.current_plan}</span>
    <span className="block text-[13px] text-muted">{detail}</span>
  </>);
}

function DebtCell({ m, currency }: { m: MemberRow; currency: string }) {
  if (Number(m.debt) > 0) {
    return (
      <span className={cx("tabular font-medium", Number(m.overdue_debt) > 0 ? "text-plate-red" : "text-[#8a5a12]")}>
        {money(m.debt, currency)}
      </span>
    );
  }
  if (Number(m.credit) > 0) return <span className="tabular text-plate-green" title="Saldo a favor">+{money(m.credit, currency)}</span>;
  return <span className="tabular text-muted">—</span>;
}

export function MembersPage() {
  const { gym } = useApp();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const [search, setSearch] = useState(params.get("q") ?? "");
  const deferredSearch = useDeferredValue(search);
  const standing = (params.get("estado") ?? "all") as StandingFilter;
  const productId = params.get("plan") ?? "all";
  const filters = useMemo<MemberFilters>(() => ({ search: deferredSearch, standing, productId }), [deferredSearch, standing, productId]);

  const members = useMembers(filters);
  const products = useProducts();
  const showMoney = can(gym.role, "money.view");

  const setParam = (k: string, v: string, empty: string) => {
    const next = new URLSearchParams(params);
    if (v === empty || v === "") next.delete(k); else next.set(k, v);
    setParams(next, { replace: true });
  };

  useEffect(() => setParam("q", deferredSearch.trim(), ""), [deferredSearch]); // eslint-disable-line react-hooks/exhaustive-deps

  // "/" enfoca el buscador, como en la mayoría de las herramientas de trabajo.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === "/" && !["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName) && !t.isContentEditable) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const rows = members.data ?? [];
  const filtered = standing !== "all" || productId !== "all" || !!deferredSearch.trim();

  return (
    <div className="mx-auto max-w-6xl">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-[32px] font-bold">Socios</h1>
          <p className="text-muted" aria-live="polite">
            {members.isLoading ? "Cargando…" : `${rows.length} ${rows.length === 1 ? "socio" : "socios"}${filtered ? " con estos filtros" : ""}`}
          </p>
        </div>
        {can(gym.role, "members.edit") && (
          <Button variant="primary" icon={<Plus className="size-4" aria-hidden />} onClick={() => setCreating(true)}>Nuevo socio</Button>
        )}
      </div>

      <div className="mt-6 flex flex-col gap-3 lg:flex-row lg:items-center">
        <label className="relative block lg:min-w-56 lg:flex-1">
          <span className="sr-only">Buscar socio</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <input
            ref={searchRef}
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Nombre, DNI o teléfono"
            className="h-10 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface pl-9 pr-10 text-[15px]"
          />
          <kbd aria-hidden className="absolute right-3 top-1/2 hidden -translate-y-1/2 rounded border border-line px-1.5 text-xs text-muted sm:block">/</kbd>
        </label>

        <div role="radiogroup" aria-label="Filtrar por estado" className="flex shrink-0 gap-1 overflow-x-auto rounded-[var(--radius-control)] bg-[#e3e8ed] p-1 [scrollbar-width:none]">
          {STANDING_FILTERS.filter((f) => showMoney || !["with_debt", "overdue"].includes(f.value)).map((f) => (
            <button
              key={f.value}
              type="button"
              role="radio"
              aria-checked={standing === f.value}
              onClick={() => setParam("estado", f.value, "all")}
              className={cx(
                "h-8 shrink-0 rounded-md px-3 text-sm font-medium",
                standing === f.value ? "bg-surface text-ink shadow-[0_1px_2px_rgba(21,32,43,0.12)]" : "text-muted hover:text-ink"
              )}
            >
              {f.label}
            </button>
          ))}
        </div>

        <label className="lg:w-52 lg:shrink-0">
          <span className="sr-only">Filtrar por plan</span>
          <Select value={productId} onChange={(e) => setParam("plan", e.target.value, "all")}>
            <option value="all">Todos los planes</option>
            {products.data?.filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </label>
      </div>

      <section className="mt-4 overflow-hidden rounded-[var(--radius-panel)] border border-line bg-surface">
        {members.error ? (
          <div className="p-4"><ErrorBox error={members.error} onRetry={() => members.refetch()} /></div>
        ) : members.isLoading ? (
          <Loading label="Cargando socios…" />
        ) : rows.length === 0 ? (
          filtered ? (
            <EmptyState title="Ningún socio coincide" action={<Button onClick={() => { setSearch(""); setParams({}, { replace: true }); }}>Quitar filtros</Button>}>
              Probá con otra búsqueda o mirá todos los estados.
            </EmptyState>
          ) : (
            <EmptyState title="Todavía no hay socios" action={can(gym.role, "members.edit") && <Button variant="primary" onClick={() => setCreating(true)}>Dar de alta al primero</Button>}>
              Cuando cargues socios vas a ver acá su plan, su deuda y su último ingreso.
            </EmptyState>
          )
        ) : (
          <table className="w-full text-left">
            <caption className="sr-only">Socios del gimnasio</caption>
            <thead className="hidden border-b border-line bg-[#f7f9fa] text-[13px] font-medium text-muted md:table-header-group">
              <tr>
                <th scope="col" className="px-4 py-2.5 font-medium">Socio</th>
                <th scope="col" className="px-4 py-2.5 font-medium">Plan vigente</th>
                <th scope="col" className="px-4 py-2.5 font-medium">Estado</th>
                {showMoney && <th scope="col" className="px-4 py-2.5 text-right font-medium">Deuda</th>}
                <th scope="col" className="hidden px-4 py-2.5 font-medium lg:table-cell">Último ingreso</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((m) => (
                <tr
                  key={m.id}
                  onClick={(e) => { if (!(e.target as HTMLElement).closest("a")) navigate(`/socios/${m.id}`); }}
                  className="grid cursor-pointer grid-cols-[1fr_auto] gap-x-3 border-b border-line px-4 py-3 last:border-0 hover:bg-[#f5f8fb] md:table-row md:p-0"
                >
                  <td className="md:px-4 md:py-3">
                    <div className="flex items-center gap-3">
                      <Plate name={m.full_name} standing={m.standing} size={38} />
                      <div className="min-w-0">
                        <Link to={`/socios/${m.id}`} className="block truncate font-medium hover:underline">{m.full_name}</Link>
                        <span className="block truncate text-[13px] text-muted">{m.phone ?? m.document_id ?? m.email ?? "Sin contacto"}</span>
                      </div>
                    </div>
                  </td>
                  <td className="col-span-2 row-start-2 mt-1 pl-[50px] text-sm md:mt-0 md:px-4 md:py-3 md:text-[15px]">{planLine(m)}</td>
                  <td className="flex flex-col items-end gap-1 self-center md:table-cell md:px-4 md:py-3">
                    <StandingBadge standing={m.standing as Standing} />
                    {showMoney && Number(m.debt) > 0 && <span className="text-sm md:hidden"><DebtCell m={m} currency={gym.currency} /></span>}
                  </td>
                  {showMoney && <td className="hidden text-right md:table-cell md:px-4 md:py-3"><DebtCell m={m} currency={gym.currency} /></td>}
                  <td className="hidden text-sm text-muted lg:table-cell lg:px-4 lg:py-3">{relativeDay(m.last_access_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <MemberFormDialog open={creating} onOpenChange={setCreating} onSaved={(id) => navigate(`/socios/${id}`)} />
    </div>
  );
}
