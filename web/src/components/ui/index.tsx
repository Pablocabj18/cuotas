// Componentes base. Un solo sistema de radios, alturas y estados para toda la app.
import * as RadixDialog from "@radix-ui/react-dialog";
import * as RadixTabs from "@radix-ui/react-tabs";
import { Loader2, X } from "lucide-react";
import {
  cloneElement, createContext, forwardRef, isValidElement, useCallback, useContext, useId, useMemo, useState,
  type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactElement, type ReactNode, type SelectHTMLAttributes,
  type TextareaHTMLAttributes
} from "react";
import { initials, STANDING } from "../../lib/format";
import type { Standing } from "../../lib/gateway/types";

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

// ---------- Botón ----------
type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md";
  loading?: boolean;
  icon?: ReactNode;
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "md", loading, icon, className, children, disabled, type = "button", ...rest }, ref
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cx(
        "inline-flex items-center justify-center gap-2 rounded-[var(--radius-control)] font-medium whitespace-nowrap",
        "transition-colors disabled:cursor-not-allowed disabled:opacity-55",
        size === "sm" ? "h-8 px-3 text-sm" : "h-10 px-4 text-[15px]",
        variant === "primary" && "bg-plate-blue text-plate-blue-ink hover:bg-[#1a43b3]",
        variant === "secondary" && "bg-surface text-ink border border-line-strong hover:bg-chalk",
        variant === "ghost" && "text-ink hover:bg-chalk",
        variant === "danger" && "bg-surface text-plate-red border border-[#e7b9b6] hover:bg-[#fbeeed]",
        className
      )}
      {...rest}
    >
      {loading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
});

// ---------- Campos ----------
type FieldProps = { label: string; hint?: string; error?: string; children: ReactElement; optional?: boolean; className?: string };

export function Field({ label, hint, error, children, optional, className }: FieldProps) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const child = isValidElement(children)
    ? cloneElement(children as ReactElement<Record<string, unknown>>, {
      id,
      "aria-invalid": error ? true : undefined,
      "aria-describedby": [hintId, errorId].filter(Boolean).join(" ") || undefined
    })
    : children;
  return (
    <div className={cx("flex flex-col gap-1.5", className)}>
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {label} {optional && <span className="font-normal text-muted">(opcional)</span>}
      </label>
      {child}
      {hint && !error && <p id={hintId} className="text-[13px] text-muted">{hint}</p>}
      {error && <p id={errorId} className="text-[13px] font-medium text-plate-red">{error}</p>}
    </div>
  );
}

const control = "h-10 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-[15px] text-ink placeholder:text-[#8a96a3] aria-[invalid=true]:border-plate-red";

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...p }, ref) {
  return <input ref={ref} className={cx(control, className)} {...p} />;
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select({ className, ...p }, ref) {
  return <select ref={ref} className={cx(control, "pr-8", className)} {...p} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...p }, ref) {
  return <textarea ref={ref} className={cx(control, "h-auto min-h-20 py-2", className)} {...p} />;
});

// ---------- Diálogo ----------
type DialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  width?: "md" | "lg";
};

export function Dialog({ open, onOpenChange, title, description, children, footer, width = "md" }: DialogProps) {
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-40 bg-[#15202b]/45" />
        <RadixDialog.Content
          className={cx(
            "fixed z-50 flex max-h-[92dvh] w-[calc(100vw-24px)] flex-col overflow-hidden bg-surface shadow-[0_24px_60px_-20px_rgba(21,32,43,0.45)]",
            "left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-[var(--radius-panel)]",
            width === "md" ? "max-w-lg" : "max-w-2xl"
          )}
        >
          <div className="flex items-start justify-between gap-4 border-b border-line px-6 py-4">
            <div>
              <RadixDialog.Title className="font-display text-xl font-semibold">{title}</RadixDialog.Title>
              {description
                ? <RadixDialog.Description className="mt-0.5 text-sm text-muted">{description}</RadixDialog.Description>
                : <RadixDialog.Description className="sr-only">{title}</RadixDialog.Description>}
            </div>
            <RadixDialog.Close className="-mr-2 rounded-md p-1.5 text-muted hover:bg-chalk hover:text-ink" aria-label="Cerrar">
              <X className="size-5" aria-hidden />
            </RadixDialog.Close>
          </div>
          <div className="overflow-y-auto px-6 py-5">{children}</div>
          {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line bg-[#f7f9fa] px-6 py-3">{footer}</div>}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

// ---------- Pestañas ----------
export function Tabs({ value, onValueChange, items, children }: {
  value: string; onValueChange: (v: string) => void; items: { value: string; label: string; count?: number }[]; children: ReactNode;
}) {
  return (
    <RadixTabs.Root value={value} onValueChange={onValueChange}>
      <RadixTabs.List aria-label="Secciones del socio" className="flex gap-1 overflow-x-auto overflow-y-hidden border-b border-line [scrollbar-width:none]">
        {items.map((t) => (
          <RadixTabs.Trigger
            key={t.value}
            value={t.value}
            className={cx(
              "relative -mb-px flex h-11 items-center gap-2 whitespace-nowrap border-b-2 border-transparent px-3 text-[15px] font-medium text-muted",
              "hover:text-ink data-[state=active]:border-plate-blue data-[state=active]:text-ink"
            )}
          >
            {t.label}
            {t.count !== undefined && <span className="tabular rounded-full bg-chalk px-1.5 text-xs text-muted">{t.count}</span>}
          </RadixTabs.Trigger>
        ))}
      </RadixTabs.List>
      {children}
    </RadixTabs.Root>
  );
}
export const TabPanel = RadixTabs.Content;

// ---------- Disco de estado (avatar) ----------
const PLATE_COLOR: Record<Standing, string> = {
  ok: "var(--color-plate-green)", pending: "var(--color-plate-yellow)", overdue: "var(--color-plate-red)",
  no_plan: "var(--color-plate-grey)", inactive: "var(--color-line-strong)"
};

/** Iniciales dentro de un aro del color del estado, como un disco de pesas. */
export function Plate({ name, standing, size = 40, settle }: { name: string; standing: Standing; size?: number; settle?: boolean }) {
  const ring = Math.max(3, Math.round(size / 9));
  return (
    <span
      aria-hidden
      className={cx("relative inline-grid shrink-0 place-items-center rounded-full font-display font-semibold", settle && "plate-settle")}
      style={{
        width: size, height: size, fontSize: size * 0.36,
        background: `radial-gradient(circle, var(--color-surface) 0 ${size / 2 - ring - 1}px, ${PLATE_COLOR[standing]} ${size / 2 - ring}px)`,
        color: standing === "inactive" ? "var(--color-muted)" : "var(--color-ink)"
      }}
    >
      {initials(name)}
    </span>
  );
}

export function StandingBadge({ standing }: { standing: Standing }) {
  const tone: Record<Standing, string> = {
    ok: "text-plate-green bg-[#e6f4ec]", pending: "text-[#8a5a12] bg-[#fbf1df]", overdue: "text-plate-red bg-[#fbeceb]",
    no_plan: "text-muted bg-chalk", inactive: "text-muted bg-chalk"
  };
  return (
    <span title={STANDING[standing].hint} className={cx("inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-[13px] font-medium", tone[standing])}>
      <span aria-hidden className="size-1.5 rounded-full" style={{ background: PLATE_COLOR[standing] }} />
      {STANDING[standing].label}
    </span>
  );
}

export function Pill({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "green" | "yellow" | "red" | "blue" }) {
  const t = {
    neutral: "bg-chalk text-muted", green: "bg-[#e6f4ec] text-plate-green", yellow: "bg-[#fbf1df] text-[#8a5a12]",
    red: "bg-[#fbeceb] text-plate-red", blue: "bg-[#e7edfb] text-plate-blue"
  }[tone];
  return <span className={cx("inline-flex h-6 items-center rounded-full px-2.5 text-[13px] font-medium", t)}>{children}</span>;
}

// ---------- Estados vacíos, carga y error ----------
export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
      <p className="font-display text-lg font-semibold">{title}</p>
      {children && <p className="max-w-md text-muted">{children}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function Loading({ label = "Cargando…" }: { label?: string }) {
  return (
    <div role="status" className="flex items-center justify-center gap-2 py-14 text-muted">
      <Loader2 className="size-5 animate-spin" aria-hidden /> {label}
    </div>
  );
}

export function ErrorBox({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-[#e7b9b6] bg-[#fbeeed] px-4 py-3 text-[#8f241f]">
      <span>{(error as Error)?.message ?? "No se pudo cargar."}</span>
      {onRetry && <Button size="sm" variant="secondary" onClick={onRetry}>Reintentar</Button>}
    </div>
  );
}

// ---------- Avisos (toasts) ----------
type Toast = { id: number; tone: "success" | "error"; text: string };
const ToastCtx = createContext<(t: Omit<Toast, "id">) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((t: Omit<Toast, "id">) => {
    const id = Date.now() + Math.random();
    setToasts((all) => [...all, { ...t, id }]);
    setTimeout(() => setToasts((all) => all.filter((x) => x.id !== id)), t.tone === "error" ? 6000 : 3200);
  }, []);
  const value = useMemo(() => push, [push]);
  return (
    <ToastCtx.Provider value={value}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed bottom-4 left-1/2 z-[60] flex w-[min(92vw,420px)] -translate-x-1/2 flex-col gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            role={t.tone === "error" ? "alert" : "status"}
            className={cx(
              "toast-in pointer-events-auto rounded-[var(--radius-control)] px-4 py-3 text-[15px] font-medium shadow-lg",
              t.tone === "success" ? "bg-floor text-white" : "bg-plate-red text-white"
            )}
          >
            {t.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
