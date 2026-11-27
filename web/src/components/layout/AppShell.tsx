import * as RadixDialog from "@radix-ui/react-dialog";
import { Banknote, DoorOpen, LayoutDashboard, LogOut, Menu, RotateCcw, Settings, Tags, Users, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { NavLink } from "react-router-dom";
import { useApp } from "../../lib/app-context";
import { ROLE } from "../../lib/format";
import { cx } from "../ui";

// Sólo se habilitan las secciones construidas. Las demás se muestran como próximas, sin simular que funcionan.
const NAV = [
  { to: "/inicio", label: "Resumen", icon: LayoutDashboard, ready: true },
  { to: "/recepcion", label: "Recepción", icon: DoorOpen, ready: true },
  { to: "/socios", label: "Socios", icon: Users, ready: true },
  { to: "/cobranzas", label: "Cobranzas", icon: Banknote, ready: false },
  { to: "/planes", label: "Planes y pases", icon: Tags, ready: false },
  { to: "/configuracion", label: "Configuración", icon: Settings, ready: false }
];

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { gym, gyms, selectGym, session, signOut } = useApp();
  return (
    <div className="flex h-full flex-col bg-floor text-floor-ink">
      <div className="px-5 pb-4 pt-5">
        <p className="font-display text-[22px] font-bold leading-tight text-white">{gym.name}</p>
        <p className="text-sm">{ROLE[gym.role]}</p>
        {gyms.length > 1 && (
          <label className="mt-3 block text-sm">
            <span className="sr-only">Cambiar de gimnasio</span>
            <select
              value={gym.id}
              onChange={(e) => selectGym(e.target.value)}
              className="h-9 w-full rounded-md border border-floor-2 bg-floor-2 px-2 text-white"
            >
              {gyms.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          </label>
        )}
      </div>

      <nav aria-label="Principal" className="flex-1 px-3">
        <ul className="flex flex-col gap-0.5">
          {NAV.map(({ to, label, icon: Icon, ready }) => (
            <li key={to}>
              {ready ? (
                <NavLink
                  to={to}
                  onClick={onNavigate}
                  className={({ isActive }) => cx(
                    "flex h-10 items-center gap-3 rounded-md px-3 font-medium",
                    isActive ? "bg-floor-2 text-white shadow-[inset_3px_0_0_var(--color-plate-blue)]" : "hover:bg-floor-2 hover:text-white"
                  )}
                >
                  <Icon className="size-[18px]" aria-hidden /> {label}
                </NavLink>
              ) : (
                <span aria-disabled="true" className="flex h-10 cursor-default items-center gap-3 rounded-md px-3 text-[#7d8b99]">
                  <Icon className="size-[18px]" aria-hidden /> {label}
                  <span className="ml-auto text-xs">Pronto</span>
                </span>
              )}
            </li>
          ))}
        </ul>
      </nav>

      <div className="border-t border-floor-2 px-3 py-3 text-sm">
        {session.demo ? (
          <div className="px-2 pb-2">
            <p className="font-medium text-white">Modo demo</p>
            <p className="text-[13px]">Datos de ejemplo guardados en este navegador.</p>
            <button
              type="button"
              onClick={async () => {
                if (confirm("¿Volver a los datos de ejemplo? Se pierde lo que cargaste en la demo.")) {
                  (await import("../../lib/gateway/demo")).resetDemo();
                }
              }}
              className="mt-2 inline-flex items-center gap-1.5 rounded-md px-2 py-1 -ml-2 hover:bg-floor-2 hover:text-white"
            >
              <RotateCcw className="size-4" aria-hidden /> Reiniciar demo
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2 px-2">
            <span className="truncate" title={session.email}>{session.email}</span>
            <button type="button" onClick={signOut} className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 hover:bg-floor-2 hover:text-white">
              <LogOut className="size-4" aria-hidden /> Salir
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const { gym } = useApp();
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[248px_1fr]">
      <a href="#contenido" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2">
        Saltar al contenido
      </a>
      <aside className="sticky top-0 hidden h-dvh lg:block"><Sidebar /></aside>

      <header className="sticky top-0 z-30 flex h-14 items-center gap-3 bg-floor px-4 text-white lg:hidden">
        <RadixDialog.Root open={open} onOpenChange={setOpen}>
          <RadixDialog.Trigger className="-ml-1 rounded-md p-2 hover:bg-floor-2" aria-label="Abrir menú">
            <Menu className="size-5" aria-hidden />
          </RadixDialog.Trigger>
          <RadixDialog.Portal>
            <RadixDialog.Overlay className="fixed inset-0 z-40 bg-black/40" />
            <RadixDialog.Content className="fixed inset-y-0 left-0 z-50 w-[280px] max-w-[85vw]">
              <RadixDialog.Title className="sr-only">Menú</RadixDialog.Title>
              <RadixDialog.Description className="sr-only">Navegación principal</RadixDialog.Description>
              <Sidebar onNavigate={() => setOpen(false)} />
              <RadixDialog.Close className="absolute right-2 top-3 rounded-md p-2 text-floor-ink hover:bg-floor-2" aria-label="Cerrar menú">
                <X className="size-5" aria-hidden />
              </RadixDialog.Close>
            </RadixDialog.Content>
          </RadixDialog.Portal>
        </RadixDialog.Root>
        <span className="font-display text-lg font-semibold">{gym.name}</span>
      </header>

      <main id="contenido" tabIndex={-1} className="min-w-0 px-4 py-6 sm:px-6 lg:px-10 lg:py-8">{children}</main>
    </div>
  );
}
