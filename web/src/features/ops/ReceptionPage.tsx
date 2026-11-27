import { CheckCircle2, Search, XCircle } from "lucide-react";
import { useDeferredValue, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Link } from "react-router-dom";
import { Button, cx, EmptyState, ErrorBox, Loading, Plate, Select, StandingBadge, useToast } from "../../components/ui";
import { toAppError } from "../../lib/errors";
import { ACCESS_REASON, dateTime, shortDate } from "../../lib/format";
import type { AccessResult } from "../../lib/gateway/types";
import { useMembers } from "../members/queries";
import { useBranches, useCheckIn, useGymAccess } from "./queries";

/**
 * Recepción: buscar al socio y registrar la entrada. La validación (plan vigente, horario, clases
 * disponibles, deuda según la regla del gimnasio) la hace la base; acá se muestra el resultado.
 * Preparado para lectores QR: el mismo flujo con check_in(p_qr_token) en lugar del id del socio.
 */
export function ReceptionPage() {
  const toast = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const [active, setActive] = useState(0);
  const [last, setLast] = useState<AccessResult | null>(null);
  const deferred = useDeferredValue(search.trim());
  const branches = useBranches();
  const [branchId, setBranchId] = useState<string>("");
  const members = useMembers({ search: deferred });
  const access = useGymAccess(12);
  const checkIn = useCheckIn();

  useEffect(() => { if (!branchId && branches.data?.length) setBranchId(branches.data[0].id); }, [branches.data, branchId]);
  useEffect(() => setActive(0), [deferred]);

  const results = deferred ? (members.data ?? []).slice(0, 8) : [];

  async function register(memberId: string) {
    if (!branchId) return;
    try {
      const r = await checkIn.mutateAsync({ branchId, memberId, key: crypto.randomUUID() });
      setLast(r);
      setSearch("");
      inputRef.current?.focus();
    } catch (ex) {
      toast({ tone: "error", text: toAppError(ex).message });
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, results.length - 1)); }
    if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    if (e.key === "Enter" && results[active]) { e.preventDefault(); register(results[active].id); }
    if (e.key === "Escape") setSearch("");
  }

  return (
    <div className="mx-auto max-w-6xl">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-[32px] font-bold">Recepción</h1>
          <p className="text-muted">Buscá al socio y registrá la entrada. Enter registra al primero de la lista.</p>
        </div>
        {(branches.data?.length ?? 0) > 1 && (
          <label className="w-56">
            <span className="sr-only">Sede</span>
            <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              {branches.data!.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </label>
        )}
      </div>

      <div className="mt-6 grid gap-8 lg:grid-cols-[1.35fr_1fr]">
        <div className="flex flex-col gap-5">
          <label className="relative block">
            <span className="sr-only">Buscar socio para registrar la entrada</span>
            <Search className="pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2 text-muted" aria-hidden />
            <input
              ref={inputRef}
              autoFocus
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder="Nombre, DNI o teléfono"
              role="combobox"
              aria-expanded={results.length > 0}
              aria-controls="reception-results"
              aria-activedescendant={results[active] ? `res-${results[active].id}` : undefined}
              className="h-14 w-full rounded-[var(--radius-panel)] border border-line-strong bg-surface pl-12 pr-4 text-lg"
            />
          </label>

          {deferred && (
            <ul id="reception-results" role="listbox" aria-label="Socios encontrados" className="divide-y divide-line overflow-hidden rounded-[var(--radius-panel)] border border-line bg-surface">
              {members.isLoading ? <li><Loading /></li> : results.length === 0 ? (
                <li><EmptyState title="Ningún socio coincide">Revisá el nombre o buscá por DNI.</EmptyState></li>
              ) : results.map((m, i) => (
                <li
                  key={m.id}
                  id={`res-${m.id}`}
                  role="option"
                  aria-selected={i === active}
                  onMouseEnter={() => setActive(i)}
                  className={cx("flex items-center gap-3 px-4 py-3", i === active && "bg-[#f1f5fe]")}
                >
                  <Plate name={m.full_name} standing={m.standing} size={40} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{m.full_name}</p>
                    <p className="truncate text-sm text-muted">
                      {m.current_plan
                        ? `${m.current_plan} · ${m.current_visits_left !== null ? `${m.current_visits_left} clases` : `vence ${shortDate(m.current_end_date)}`}`
                        : "Sin plan vigente"}
                    </p>
                  </div>
                  <StandingBadge standing={m.standing} />
                  <Button size="sm" variant={i === active ? "primary" : "secondary"} loading={checkIn.isPending && i === active} onClick={() => register(m.id)}>
                    Registrar entrada
                  </Button>
                </li>
              ))}
            </ul>
          )}

          <ResultCard result={last} />
        </div>

        <section aria-labelledby="hoy-h">
          <h2 id="hoy-h" className="mb-3 text-lg font-semibold">Últimos movimientos</h2>
          {access.error ? <ErrorBox error={access.error} onRetry={() => access.refetch()} /> : access.isLoading ? <Loading /> : !access.data?.length ? (
            <EmptyState title="Todavía no hay entradas registradas" />
          ) : (
            <ul className="divide-y divide-line rounded-[var(--radius-panel)] border border-line bg-surface">
              {access.data.map((a) => (
                <li key={a.id} className="flex items-center gap-3 px-4 py-2.5">
                  <span aria-hidden className={cx("size-2 shrink-0 rounded-full", a.result === "granted" ? "bg-plate-green" : "bg-plate-red")} />
                  <div className="min-w-0 flex-1">
                    {a.member_id ? <Link to={`/socios/${a.member_id}`} className="block truncate font-medium hover:underline">{a.member_name}</Link> : <span className="font-medium">Credencial desconocida</span>}
                    <span className="block truncate text-sm text-muted">
                      {a.result === "granted" ? (a.direction === "out" ? "Salida" : "Entrada") : ACCESS_REASON[a.reason] ?? a.reason}
                    </span>
                  </div>
                  <span className="shrink-0 text-sm tabular text-muted">{dateTime(a.occurred_at)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function ResultCard({ result }: { result: AccessResult | null }) {
  // Región viva: los lectores de pantalla anuncian el resultado de cada ingreso.
  return (
    <div aria-live="assertive" aria-atomic="true">
      {result && (
        <div
          key={result.event_id}
          className={cx(
            "toast-in flex items-start gap-4 rounded-[var(--radius-panel)] border-2 px-5 py-4",
            result.result === "granted" ? "border-plate-green bg-[#e9f6ee]" : "border-plate-red bg-[#fcecea]"
          )}
        >
          {result.result === "granted"
            ? <CheckCircle2 className="mt-0.5 size-8 shrink-0 text-plate-green" aria-hidden />
            : <XCircle className="mt-0.5 size-8 shrink-0 text-plate-red" aria-hidden />}
          <div>
            <p className="font-display text-2xl font-bold">{result.result === "granted" ? "Puede pasar" : "No puede pasar"}</p>
            <p className="text-lg font-medium">{result.member_name}</p>
            <p className="mt-1 text-[15px]">
              {result.result === "granted"
                ? [
                  result.membership_name,
                  result.visits_remaining !== null ? `le quedan ${result.visits_remaining} clases` : result.valid_until && `vigente hasta ${shortDate(result.valid_until)}`
                ].filter(Boolean).join(" · ")
                : ACCESS_REASON[result.reason] ?? result.reason}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
