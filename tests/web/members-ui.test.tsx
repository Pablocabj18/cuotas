// @vitest-environment jsdom
// Integración de interfaz: componentes reales + capa de datos real (Postgres en PGlite con RLS).
import "@testing-library/jest-dom/vitest";
import { PGlite } from "@electric-sql/pglite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { ToastProvider } from "../../web/src/components/ui";
import { MemberDetailPage } from "../../web/src/features/members/MemberDetailPage";
import { MembersPage } from "../../web/src/features/members/MembersPage";
import { DashboardPage } from "../../web/src/features/ops/DashboardPage";
import { ReceptionPage } from "../../web/src/features/ops/ReceptionPage";
import { AppProvider } from "../../web/src/lib/app-context";
import { seedDemo } from "../../web/src/lib/gateway/demoSeed";
import { createLocalGateway, PG_PARSERS } from "../../web/src/lib/gateway/local";
import { applyMigrations, runAs } from "../../web/src/lib/gateway/pgliteEnv";
import type { Gateway, GymSummary, StaffRole } from "../../web/src/lib/gateway/types";
import { readMigrations } from "../db/harness";

let pg: PGlite;
let owner: Gateway;
let gyms: GymSummary[];

beforeAll(async () => {
  // jsdom no trae estas APIs que usan Radix.
  window.HTMLElement.prototype.scrollIntoView ??= () => {};
  window.HTMLElement.prototype.hasPointerCapture ??= () => false;
  window.HTMLElement.prototype.releasePointerCapture ??= () => {};
  pg = await PGlite.create({ parsers: PG_PARSERS });
  await applyMigrations(pg, readMigrations());
  const { userId } = await seedDemo(pg);
  owner = createLocalGateway(pg, { userId, email: "demo", demo: true });
  gyms = await owner.listMyGyms();
});

afterEach(cleanup);

function renderApp(path: string, gateway = owner, role?: StaffRole) {
  const gym = { ...gyms[0], role: role ?? gyms[0].role };
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <AppProvider value={{ gateway, session: { userId: "x", email: "demo", demo: true }, gyms: [gym], gym, selectGym: () => {}, signOut: async () => {} }}>
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route path="/inicio" element={<DashboardPage />} />
              <Route path="/recepcion" element={<ReceptionPage />} />
              <Route path="/socios" element={<MembersPage />} />
              <Route path="/socios/:id" element={<MemberDetailPage />} />
            </Routes>
          </MemoryRouter>
        </AppProvider>
      </ToastProvider>
    </QueryClientProvider>
  );
}

const rows = () => screen.getAllByRole("row").slice(1);

describe("listado de socios", () => {
  test("muestra los socios con su estado y filtra por deuda", async () => {
    const user = userEvent.setup();
    renderApp("/socios");
    expect(await screen.findByText("14 socios")).toBeInTheDocument();
    expect(rows()).toHaveLength(14);

    await user.click(screen.getByRole("radio", { name: "Vencidos" }));
    await waitFor(() => expect(screen.getByText(/con estos filtros/)).toBeInTheDocument());
    await waitFor(() => expect(rows().every((r) => within(r).queryByText("Vencida"))).toBe(true));
  });

  test("busca por nombre", async () => {
    const user = userEvent.setup();
    renderApp("/socios");
    await screen.findByText("14 socios");
    await user.type(screen.getByRole("searchbox", { name: "Buscar socio" }), "romero");
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]).toHaveTextContent("Sofía Romero");
  });

  test("sin resultados ofrece quitar filtros", async () => {
    const user = userEvent.setup();
    renderApp("/socios");
    await screen.findByText("14 socios");
    await user.type(screen.getByRole("searchbox", { name: "Buscar socio" }), "zzzz");
    expect(await screen.findByText("Ningún socio coincide")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Quitar filtros" }));
    await waitFor(() => expect(rows()).toHaveLength(14));
  });

  test("un profesor no ve montos ni el filtro de deuda", async () => {
    renderApp("/socios", owner, "trainer");
    await screen.findByText("14 socios");
    expect(screen.queryByRole("columnheader", { name: "Deuda" })).not.toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: "Con deuda" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Nuevo socio" })).not.toBeInTheDocument();
  });
});

describe("alta de socio", () => {
  test("valida antes de enviar y muestra el error de documento duplicado en su campo", async () => {
    const user = userEvent.setup();
    renderApp("/socios");
    await screen.findByText("14 socios");
    await user.click(screen.getByRole("button", { name: "Nuevo socio" }));
    const dialog = await screen.findByRole("dialog", { name: "Nuevo socio" });

    await user.click(within(dialog).getByRole("button", { name: "Dar de alta" }));
    expect(within(dialog).getByText("Escribí nombre y apellido.")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Nombre y apellido")).toHaveAttribute("aria-invalid", "true");

    await user.type(within(dialog).getByLabelText("Nombre y apellido"), "Prueba Duplicado");
    await user.type(within(dialog).getByLabelText(/Documento/), "32.111.222");
    await user.click(within(dialog).getByRole("button", { name: "Dar de alta" }));
    expect(await within(dialog).findByText("Ya hay un socio con ese documento.")).toBeInTheDocument();
  });
});

describe("ficha del socio", () => {
  test("vender un plan con descuento actualiza deuda e historial", async () => {
    const user = userEvent.setup();
    const [m] = await owner.listMembers(gyms[0].id, { search: "Julieta" });
    renderApp(`/socios/${m.id}`);
    expect(await screen.findByRole("heading", { name: "Julieta Rojas" })).toBeInTheDocument();
    expect(screen.getByText("Sin plan")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Vender plan" }));
    const dialog = await screen.findByRole("dialog", { name: "Vender plan o pase" });
    await user.click(within(dialog).getByRole("radio", { name: /Trimestral/ }));
    await user.type(within(dialog).getByLabelText(/Descuento/), "6000");
    await user.click(within(dialog).getByRole("button", { name: /Vender por/ }));
    expect(await within(dialog).findByText("Escribí el motivo del descuento.")).toBeInTheDocument();

    await user.type(within(dialog).getByLabelText("Motivo del descuento"), "Promo trimestral");
    await user.click(within(dialog).getByRole("button", { name: /Vender por \$\s?80\.000/ }));
    expect(await screen.findByText("Trimestral vendido a Julieta Rojas")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByText("Debe")).toBeInTheDocument());

    const [after] = await owner.listMembers(gyms[0].id, { search: "Julieta" });
    expect([after.current_plan, after.debt]).toEqual(["Trimestral", "80000.00"]);
  });

  test("un id de otro gimnasio muestra 'no encontrado' sin datos", async () => {
    const [{ id: other }] = (await pg.query<{ id: string }>("insert into auth.users (email) values ('x@y.z') returning id")).rows;
    const [{ g }] = await runAs<{ g: string }>(pg, other, "select public.create_gym('Ajeno', 'ajeno-ui') as g");
    const [{ id }] = await runAs<{ id: string }>(pg, other, "insert into public.members (gym_id, full_name) values ($1, 'Secreto') returning id", [g]);
    renderApp(`/socios/${id}`);
    expect(await screen.findByText("No encontramos ese socio")).toBeInTheDocument();
    expect(screen.queryByText("Secreto")).not.toBeInTheDocument();
  });
});

describe("demo: cobrar, recepción y resumen", () => {
  test("cobrar más de lo que debe salda la deuda y deja saldo a favor", async () => {
    const user = userEvent.setup();
    const [m] = await owner.listMembers(gyms[0].id, { search: "Camila" });
    renderApp(`/socios/${m.id}`);
    await screen.findByRole("heading", { name: "Camila Herrera" });
    await user.click(screen.getByRole("button", { name: "Cobrar" }));
    const dialog = await screen.findByRole("dialog", { name: "Cobrar a Camila Herrera" });
    const amount = within(dialog).getByLabelText("Monto");
    expect(amount).toHaveValue("26000");
    await user.clear(amount);
    await user.type(amount, "30.000");
    expect(within(dialog).getByText(/4\.000 quedan a favor/)).toBeInTheDocument();
    await user.click(within(dialog).getByText("Mercado Pago"));
    await user.click(within(dialog).getByRole("button", { name: /Cobrar \$\s?30\.000/ }));
    expect(await screen.findByText(/Pago registrado · comprobante \d{6}/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("Sin plan")).toBeInTheDocument()); // pagó todo, pero no tiene plan vigente
    const after = await owner.getMember(gyms[0].id, m.id);
    expect([after?.debt, after?.credit]).toEqual(["0.00", "4000.00"]);
  });

  test("recepción: Enter registra la entrada y muestra el resultado", async () => {
    const user = userEvent.setup();
    renderApp("/recepcion");
    const box = await screen.findByRole("combobox", { name: /Buscar socio/ });
    await user.type(box, "Florencia");
    await screen.findByRole("option", { name: /Florencia Castro/ });
    await user.keyboard("{Enter}");
    expect(await screen.findByText("Puede pasar")).toBeInTheDocument();
    await user.type(box, "Franco"); // dado de baja
    await screen.findByRole("option", { name: /Franco Molina/ });
    await user.keyboard("{Enter}");
    expect(await screen.findByText("No puede pasar")).toBeInTheDocument();
    expect(screen.getAllByText("Socio dado de baja").length).toBeGreaterThan(0);
  });

  test("resumen muestra cobros, deuda y entradas", async () => {
    renderApp("/inicio");
    expect(await screen.findByRole("heading", { name: "Resumen" })).toBeInTheDocument();
    expect(screen.getByText("Cobrado hoy")).toBeInTheDocument();
    expect(screen.getByText("Entradas hoy")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Cobros del mes por medio de pago" })).toBeInTheDocument();
  });

  test("un profesor ve el resumen sin montos", async () => {
    renderApp("/inicio", owner, "trainer");
    await screen.findByRole("heading", { name: "Resumen" });
    expect(screen.queryByText("Cobrado hoy")).not.toBeInTheDocument();
    expect(screen.getByText("Entradas hoy")).toBeInTheDocument();
  });
});
