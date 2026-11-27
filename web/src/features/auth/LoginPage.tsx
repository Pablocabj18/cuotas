import { useState, type FormEvent } from "react";
import { Button, Field, Input } from "../../components/ui";
import { toAppError } from "../../lib/errors";
import type { Gateway, Session } from "../../lib/gateway/types";

export function LoginPage({ gateway, onSignedIn }: { gateway: Gateway; onSignedIn: (s: Session) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onSignedIn(await gateway.signIn(email.trim(), password));
    } catch (ex) {
      setError(toAppError(ex).message);
      setPassword("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-dvh place-items-center bg-floor px-4">
      <form onSubmit={submit} className="w-full max-w-sm rounded-[var(--radius-panel)] bg-surface p-7" noValidate={false}>
        <h1 className="font-display text-2xl font-semibold">Ingresá a tu gimnasio</h1>
        <p className="mt-1 text-muted">Con el email y la contraseña que te dio el dueño.</p>
        <div className="mt-6 flex flex-col gap-4">
          <Field label="Email">
            <Input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field label="Contraseña">
            <Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          {error && <p role="alert" className="text-sm font-medium text-plate-red">{error}</p>}
          <Button type="submit" variant="primary" loading={busy} className="mt-1 w-full">Ingresar</Button>
        </div>
      </form>
    </main>
  );
}
