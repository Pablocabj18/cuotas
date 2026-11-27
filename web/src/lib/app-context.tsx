// Estado global mínimo: capa de datos, sesión y gimnasio activo.
// Todo dato de negocio se pide con el id del gimnasio activo; la base vuelve a verificar el acceso.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { getGateway } from "./gateway";
import type { Gateway, GymSummary, Session } from "./gateway/types";

type AppState = {
  gateway: Gateway;
  session: Session;
  gyms: GymSummary[];
  gym: GymSummary;
  selectGym: (id: string) => void;
  signOut: () => Promise<void>;
};

const Ctx = createContext<AppState | null>(null);

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useApp fuera de AppProvider");
  return v;
}

const GYM_KEY = "cuotas.gym";

type Boot =
  | { status: "loading" }
  | { status: "error"; error: unknown }
  | { status: "signed_out"; gateway: Gateway; onSignedIn: (s: Session) => void }
  | { status: "no_gym"; gateway: Gateway; session: Session; signOut: () => Promise<void> }
  | { status: "ready"; value: AppState };

export function useBoot(): Boot {
  const qc = useQueryClient();
  const [gateway, setGateway] = useState<Gateway | null>(null);
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [error, setError] = useState<unknown>(null);
  const [gymId, setGymId] = useState<string | null>(() => localStorage.getItem(GYM_KEY));

  useEffect(() => {
    getGateway()
      .then(async (g) => {
        setGateway(g);
        setSession(await g.getSession());
      })
      .catch(setError);
  }, []);

  const gyms = useQuery({
    queryKey: ["gyms", session?.userId],
    queryFn: () => gateway!.listMyGyms(),
    enabled: !!gateway && !!session
  });

  const signOut = useCallback(async () => {
    await gateway?.signOut();
    qc.clear();
    localStorage.removeItem(GYM_KEY);
    setSession(null);
  }, [gateway, qc]);

  const selectGym = useCallback((id: string) => {
    localStorage.setItem(GYM_KEY, id);
    qc.clear();
    setGymId(id);
  }, [qc]);

  const value = useMemo<AppState | null>(() => {
    if (!gateway || !session || !gyms.data?.length) return null;
    const gym = gyms.data.find((g) => g.id === gymId) ?? gyms.data[0];
    return { gateway, session, gyms: gyms.data, gym, selectGym, signOut };
  }, [gateway, session, gyms.data, gymId, selectGym, signOut]);

  if (error || gyms.error) return { status: "error", error: error ?? gyms.error };
  if (!gateway || session === undefined) return { status: "loading" };
  if (!session) return { status: "signed_out", gateway, onSignedIn: setSession };
  if (gyms.isLoading) return { status: "loading" };
  if (!value) return { status: "no_gym", gateway, session, signOut };
  return { status: "ready", value };
}

export function AppProvider({ value, children }: { value: AppState; children: ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
