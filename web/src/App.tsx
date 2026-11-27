import { HashRouter, Navigate, Route, Routes } from "react-router-dom";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { AppShell } from "./components/layout/AppShell";
import { Button, ErrorBox, Loading } from "./components/ui";
import { LoginPage } from "./features/auth/LoginPage";
import { MemberDetailPage } from "./features/members/MemberDetailPage";
import { MembersPage } from "./features/members/MembersPage";
import { DashboardPage } from "./features/ops/DashboardPage";
import { ReceptionPage } from "./features/ops/ReceptionPage";
import { AppProvider, useBoot } from "./lib/app-context";
import { isDemo } from "./lib/gateway";

// HashRouter: funciona en GitHub Pages sin configurar redirecciones del servidor.
export function App() {
  const boot = useBoot();

  if (boot.status === "loading") {
    return (
      <div className="grid min-h-dvh place-items-center">
        <Loading label={isDemo ? "Preparando la demo (la primera vez tarda unos segundos)…" : "Cargando…"} />
      </div>
    );
  }
  if (boot.status === "error") {
    return <div className="mx-auto mt-24 max-w-lg px-4"><ErrorBox error={boot.error} onRetry={() => location.reload()} /></div>;
  }
  if (boot.status === "signed_out") return <LoginPage gateway={boot.gateway} onSignedIn={boot.onSignedIn} />;
  if (boot.status === "no_gym") {
    return (
      <main className="mx-auto mt-24 max-w-lg px-4">
        <h1 className="font-display text-2xl font-semibold">Tu usuario no tiene un gimnasio asignado</h1>
        <p className="mt-2 text-muted">Pedile al dueño del gimnasio que te agregue al equipo con el email {boot.session.email}.</p>
        <Button className="mt-6" onClick={boot.signOut}>Salir</Button>
      </main>
    );
  }

  return (
    <AppProvider value={boot.value}>
      <HashRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AppShell>
          <ErrorBoundary>
          <Routes>
            <Route path="/inicio" element={<DashboardPage />} />
            <Route path="/recepcion" element={<ReceptionPage />} />
            <Route path="/socios" element={<MembersPage />} />
            <Route path="/socios/:id" element={<MemberDetailPage />} />
            <Route path="*" element={<Navigate to="/inicio" replace />} />
          </Routes>
          </ErrorBoundary>
        </AppShell>
      </HashRouter>
    </AppProvider>
  );
}
