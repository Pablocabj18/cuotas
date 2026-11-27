import { useEffect, useState, type FormEvent } from "react";
import { Button, Dialog, Field, Input, Textarea, useToast } from "../../components/ui";
import { toAppError } from "../../lib/errors";
import type { MemberRow } from "../../lib/gateway/types";
import { useSaveMember } from "./queries";
import { emptyForm, parseMember, toForm, type MemberFormErrors, type MemberFormValues } from "./schema";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  member?: MemberRow | null;
  onSaved?: (id: string) => void;
};

export function MemberFormDialog({ open, onOpenChange, member, onSaved }: Props) {
  const [values, setValues] = useState<MemberFormValues>(emptyForm);
  const [errors, setErrors] = useState<MemberFormErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const save = useSaveMember();
  const toast = useToast();

  useEffect(() => {
    if (open) {
      setValues(member ? toForm(member) : emptyForm());
      setErrors({});
      setFormError(null);
    }
  }, [open, member]);

  const set = (k: keyof MemberFormValues) => (e: { target: { value: string } }) => {
    setValues((v) => ({ ...v, [k]: e.target.value }));
    if (errors[k]) setErrors((x) => ({ ...x, [k]: undefined }));
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = parseMember(values);
    if (!parsed.ok) {
      setErrors(parsed.errors);
      return;
    }
    setFormError(null);
    try {
      const id = await save.mutateAsync({ id: member?.id, input: parsed.data });
      toast({ tone: "success", text: member ? "Cambios guardados" : `${parsed.data.full_name} ya es socio` });
      onOpenChange(false);
      onSaved?.(id);
    } catch (ex) {
      const err = toAppError(ex);
      if (err.code === "document_taken") setErrors((x) => ({ ...x, document_id: err.message }));
      else if (err.code === "invalid_email") setErrors((x) => ({ ...x, email: err.message }));
      else setFormError(err.message);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={member ? "Editar socio" : "Nuevo socio"}
      description={member ? member.full_name : "Sólo el nombre es obligatorio. El resto lo podés completar después."}
      width="lg"
      footer={<>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancelar</Button>
        <Button variant="primary" type="submit" form="member-form" loading={save.isPending}>
          {member ? "Guardar cambios" : "Dar de alta"}
        </Button>
      </>}
    >
      <form id="member-form" onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
        <Field label="Nombre y apellido" error={errors.full_name} className="sm:col-span-2">
          <Input value={values.full_name} onChange={set("full_name")} maxLength={120} autoFocus autoComplete="off" />
        </Field>
        <Field label="Documento" optional error={errors.document_id} hint="DNI o pasaporte, sin puntos.">
          <Input value={values.document_id} onChange={set("document_id")} inputMode="text" maxLength={24} />
        </Field>
        <Field label="Teléfono (WhatsApp)" optional error={errors.phone}>
          <Input type="tel" value={values.phone} onChange={set("phone")} placeholder="11 2233 4455" maxLength={30} />
        </Field>
        <Field label="Email" optional error={errors.email}>
          <Input type="email" value={values.email} onChange={set("email")} maxLength={160} />
        </Field>
        <Field label="Fecha de nacimiento" optional error={errors.birth_date}>
          <Input type="date" value={values.birth_date} onChange={set("birth_date")} />
        </Field>
        <Field label="Socio desde" error={errors.member_since}>
          <Input type="date" value={values.member_since} onChange={set("member_since")} />
        </Field>
        <Field label="Contacto de emergencia" optional error={errors.emergency_contact}>
          <Input value={values.emergency_contact} onChange={set("emergency_contact")} placeholder="Nombre y teléfono" maxLength={160} />
        </Field>
        <Field label="Observaciones" optional error={errors.notes} className="sm:col-span-2" hint="Lesiones, indicaciones médicas, preferencias.">
          <Textarea value={values.notes} onChange={set("notes")} maxLength={1000} rows={3} />
        </Field>
        {formError && <p role="alert" className="text-sm font-medium text-plate-red sm:col-span-2">{formError}</p>}
      </form>
    </Dialog>
  );
}
