import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Button, cx, Dialog, Field, Input, Textarea, useToast } from "../../components/ui";
import { useApp } from "../../lib/app-context";
import { toAppError } from "../../lib/errors";
import { KIND, money, productSummary, todayISO } from "../../lib/format";
import type { MemberRow, MembershipRow } from "../../lib/gateway/types";
import { can } from "../../lib/permissions";
import { useCancelMembership, useProducts, useSellMembership } from "./queries";

export function SellMembershipDialog({ open, onOpenChange, member }: { open: boolean; onOpenChange: (o: boolean) => void; member: MemberRow }) {
  const { gym } = useApp();
  const products = useProducts();
  const sell = useSellMembership(member.id);
  const toast = useToast();

  const [productId, setProductId] = useState("");
  const [start, setStart] = useState(todayISO());
  const [autoRenew, setAutoRenew] = useState(false);
  const [discount, setDiscount] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Una clave por apertura del diálogo: un doble click o un reintento no crean dos ventas.
  const [idempotencyKey, setKey] = useState(() => crypto.randomUUID());

  const active = useMemo(() => products.data?.filter((p) => p.active) ?? [], [products.data]);
  const product = active.find((p) => p.id === productId);

  useEffect(() => {
    if (!open) return;
    setKey(crypto.randomUUID());
    setProductId(member.current_product_id ?? "");
    setStart(member.current_end_date && member.current_end_date >= todayISO() ? nextDay(member.current_end_date) : todayISO());
    setDiscount("");
    setReason("");
    setError(null);
  }, [open, member]);

  useEffect(() => { if (product) setAutoRenew(product.auto_renew_default); }, [product]);

  const discountValue = discount === "" ? 0 : Number(discount.replace(",", "."));
  const total = product ? Math.max(0, Number(product.price) - (Number.isFinite(discountValue) ? discountValue : 0)) : 0;
  const canDiscount = can(gym.role, "memberships.cancel"); // descuentos: owner/admin, igual que en la base

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!product) return setError("Elegí un plan o pase.");
    if (!Number.isFinite(discountValue) || discountValue < 0) return setError("Revisá el descuento.");
    if (discountValue > Number(product.price)) return setError("El descuento no puede superar el precio.");
    if (discountValue > 0 && reason.trim().length < 3) return setError("Escribí el motivo del descuento.");
    try {
      await sell.mutateAsync({
        productId: product.id, startDate: start, autoRenew, discount: discountValue,
        discountReason: discountValue > 0 ? reason.trim() : null, idempotencyKey
      });
      toast({ tone: "success", text: `${product.name} vendido a ${member.full_name}` });
      onOpenChange(false);
    } catch (ex) {
      setError(toAppError(ex).message);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Vender plan o pase"
      description={`Para ${member.full_name}. Se genera la cuota a cobrar; el cobro se registra aparte.`}
      width="lg"
      footer={<>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancelar</Button>
        <Button variant="primary" type="submit" form="sell-form" loading={sell.isPending} disabled={!product}>
          {product ? `Vender por ${money(total, gym.currency)}` : "Vender"}
        </Button>
      </>}
    >
      <form id="sell-form" onSubmit={submit} className="flex flex-col gap-5">
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Plan o pase</legend>
          {products.isLoading ? <p className="text-muted">Cargando planes…</p> : active.length === 0 ? (
            <p className="text-muted">No hay planes activos. Cargalos en Planes y pases.</p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {active.map((p) => (
                <label
                  key={p.id}
                  className={cx(
                    "flex cursor-pointer flex-col rounded-[var(--radius-control)] border px-3 py-2.5",
                    "has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-plate-blue",
                    productId === p.id ? "border-plate-blue bg-[#f1f5fe] shadow-[inset_0_0_0_1px_var(--color-plate-blue)]" : "border-line-strong hover:bg-chalk"
                  )}
                >
                  <input type="radio" name="product" value={p.id} checked={productId === p.id} onChange={() => setProductId(p.id)} className="sr-only" />
                  <span className="flex items-baseline justify-between gap-3">
                    <span className="font-medium">{p.name}</span>
                    <span className="tabular font-display text-lg font-semibold">{money(p.price, gym.currency)}</span>
                  </span>
                  <span className="text-[13px] text-muted">{KIND[p.kind]} · {productSummary(p)}</span>
                </label>
              ))}
            </div>
          )}
        </fieldset>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Empieza el" hint={member.current_end_date && member.current_end_date >= todayISO() ? "Propuesto: el día siguiente al vencimiento del plan actual." : undefined}>
            <Input type="date" value={start} onChange={(e) => setStart(e.target.value)} required />
          </Field>
          <label className="flex items-center gap-3 self-end rounded-[var(--radius-control)] border border-line-strong px-3 py-2.5">
            <input type="checkbox" checked={autoRenew} onChange={(e) => setAutoRenew(e.target.checked)} className="size-4 accent-[var(--color-plate-blue)]" />
            <span>
              <span className="block font-medium">Renovar automáticamente</span>
              <span className="block text-[13px] text-muted">Genera la cuota del período siguiente.</span>
            </span>
          </label>
        </div>

        {canDiscount && product && Number(product.price) > 0 && (
          <div className="grid gap-4 sm:grid-cols-[180px_1fr]">
            <Field label="Descuento" optional>
              <Input inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value)} placeholder="0" />
            </Field>
            {discountValue > 0 && (
              <Field label="Motivo del descuento" hint="Queda registrado en la auditoría.">
                <Textarea rows={1} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
              </Field>
            )}
          </div>
        )}

        {error && <p role="alert" className="text-sm font-medium text-plate-red">{error}</p>}
      </form>
    </Dialog>
  );
}

function nextDay(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  return todayISO(new Date(y, m - 1, d + 1));
}

export function CancelMembershipDialog({ membership, onOpenChange }: { membership: MembershipRow | null; onOpenChange: (o: boolean) => void }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const cancel = useCancelMembership();
  const toast = useToast();

  useEffect(() => { setReason(""); setError(null); }, [membership]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!membership) return;
    if (reason.trim().length < 3) return setError("Escribí el motivo (al menos 3 letras).");
    try {
      await cancel.mutateAsync({ id: membership.id, reason: reason.trim() });
      toast({ tone: "success", text: "Membresía cancelada" });
      onOpenChange(false);
    } catch (ex) {
      setError(toAppError(ex).message);
    }
  }

  return (
    <Dialog
      open={!!membership}
      onOpenChange={onOpenChange}
      title="Cancelar membresía"
      description={membership ? `${membership.product_name}. Deja de dar acceso y no se renueva. Las cuotas generadas no se borran: si corresponde, anulalas desde Cobranzas.` : undefined}
      footer={<>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>Volver</Button>
        <Button variant="danger" type="submit" form="cancel-form" loading={cancel.isPending}>Cancelar membresía</Button>
      </>}
    >
      <form id="cancel-form" onSubmit={submit} className="flex flex-col gap-3">
        <Field label="Motivo" error={error ?? undefined} hint="Queda en el historial del socio.">
          <Textarea autoFocus rows={2} value={reason} onChange={(e) => { setReason(e.target.value); setError(null); }} maxLength={300} />
        </Field>
      </form>
    </Dialog>
  );
}
