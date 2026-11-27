import { useEffect, useState, type FormEvent } from "react";
import { Button, cx, Dialog, Field, Input, useToast } from "../../components/ui";
import { useApp } from "../../lib/app-context";
import { toAppError } from "../../lib/errors";
import { METHOD, money } from "../../lib/format";
import type { ChargeRow, MemberRow, PaymentMethod } from "../../lib/gateway/types";
import { useRegisterPayment } from "./queries";

const METHODS: PaymentMethod[] = ["cash", "transfer", "mercado_pago", "debit_card", "credit_card", "other"];

type Props = {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  member: MemberRow;
  /** Si se cobra una cuota puntual; si no, se imputa a las deudas de la más vieja a la más nueva. */
  charge?: ChargeRow | null;
};

export function PayDialog({ open, onOpenChange, member, charge }: Props) {
  const { gym } = useApp();
  const pay = useRegisterPayment(member.id);
  const toast = useToast();
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<PaymentMethod>("cash");
  const [reference, setReference] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Una clave por apertura: si se corta la conexión y se reintenta, no se cobra dos veces.
  const [key, setKey] = useState(() => crypto.randomUUID());

  const due = Number(charge ? charge.balance : member.debt);

  useEffect(() => {
    if (!open) return;
    setKey(crypto.randomUUID());
    setAmount(due > 0 ? String(due).replace(".", ",") : "");
    setMethod("cash");
    setReference("");
    setError(null);
  }, [open, due]);

  const value = Number(amount.replace(/\./g, "").replace(",", "."));
  const extra = Number.isFinite(value) && value > due ? value - due : 0;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!Number.isFinite(value) || value <= 0) return setError("Poné un monto mayor a cero.");
    try {
      const r = await pay.mutateAsync({
        amount: Math.round(value * 100) / 100, method, idempotencyKey: key,
        chargeIds: charge ? [charge.charge_id] : null, reference: reference.trim() || null
      });
      toast({ tone: "success", text: `Pago registrado · comprobante ${String(r.receipt_number).padStart(6, "0")}` });
      onOpenChange(false);
    } catch (ex) {
      setError(toAppError(ex).message);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Cobrar a ${member.full_name}`}
      description={charge ? `${charge.description}. Falta ${money(charge.balance, gym.currency)}.` : due > 0 ? `Debe ${money(due, gym.currency)} en total. Se aplica primero a lo más viejo.` : "No tiene deuda: el pago queda como saldo a favor."}
      footer={<>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancelar</Button>
        <Button variant="primary" type="submit" form="pay-form" loading={pay.isPending}>
          {Number.isFinite(value) && value > 0 ? `Cobrar ${money(value, gym.currency)}` : "Cobrar"}
        </Button>
      </>}
    >
      <form id="pay-form" onSubmit={submit} className="flex flex-col gap-5">
        <Field label="Monto" hint={extra > 0 ? `${money(extra, gym.currency)} quedan a favor del socio.` : undefined}>
          <Input inputMode="decimal" autoFocus value={amount} onChange={(e) => setAmount(e.target.value)} className="tabular font-display text-xl font-semibold" />
        </Field>
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Medio de pago</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {METHODS.map((m) => (
              <label
                key={m}
                className={cx(
                  "flex h-10 cursor-pointer items-center justify-center rounded-[var(--radius-control)] border text-[15px] font-medium",
                  "has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-plate-blue",
                  method === m ? "border-plate-blue bg-[#f1f5fe] text-plate-blue shadow-[inset_0_0_0_1px_var(--color-plate-blue)]" : "border-line-strong hover:bg-chalk"
                )}
              >
                <input type="radio" name="method" value={m} checked={method === m} onChange={() => setMethod(m)} className="sr-only" />
                {METHOD[m]}
              </label>
            ))}
          </div>
        </fieldset>
        {method !== "cash" && (
          <Field label="Referencia" optional hint="Número de operación, para conciliar después.">
            <Input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100} />
          </Field>
        )}
        {error && <p role="alert" className="text-sm font-medium text-plate-red">{error}</p>}
      </form>
    </Dialog>
  );
}
