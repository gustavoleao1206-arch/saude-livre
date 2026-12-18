"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { GROUPS } from "@/config/navigation";
import { useForm, type DefaultValues, type FieldValues, type Path } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import type { PermissionCode, SessionContext } from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { createAdminData } from "../data";
import { ProblemError, problemFieldErrors, problemMessage } from "@/lib/api/problem";
import { PageHeader } from "@/components/ds/page-header";
import { EmptyState } from "@/components/ds/empty-state";
import { ErrorState } from "@/components/ds/error-state";
import { FormField } from "@/components/ds/form-field";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";

export const selectClass =
  "h-10 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60";
export const dateTime = (value: string) =>
  new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(new Date(value));
export function useAdmin() {
  const session = useSession();
  return useMemo(() => createAdminData(session), [session]);
}
/** Avisa a `AdminPage` que a API recusou a área (a página inteira passa a "sem acesso"). */
const DenyContext = createContext<(() => void) | null>(null);
export function AdminPage({
  title,
  description,
  permission,
  children,
  actions,
}: {
  title: string;
  description: string;
  permission: PermissionCode;
  children: ReactNode;
  actions?: ReactNode;
}) {
  const session = useSession();
  // 403 `access.forbidden` de qualquer carga da área vale para esta sessão; outra sessão (troca de
  // unidade, nova navegação) volta a decidir pelas permissões dela.
  const [deniedFor, setDeniedFor] = useState<SessionContext | null>(null);
  const deny = useCallback(() => setDeniedFor(session), [session]);
  const allowed = session.permissions.includes(permission) && deniedFor !== session;
  return (
    <div className="min-w-0 space-y-6">
      <PageHeader
        title={title}
        description={description}
        breadcrumb={[{ label: GROUPS.management }, { label: title }]}
        actions={allowed ? actions : undefined}
      />
      {allowed ? <DenyContext.Provider value={deny}>{children}</DenyContext.Provider> : <NoAccess />}
    </div>
  );
}
/** Sem a permissão da área: pela sessão (nada é buscado) ou pela API (403 `access.forbidden`). */
export function NoAccess() {
  return (
    <EmptyState
      title="Você não tem acesso a esta área"
      description="Seu papel não permite acessar esta área. Procure o administrador da rede."
    />
  );
}
/** A API recusou a área para esta sessão (ex.: papel alterado depois de a página abrir). */
export const isForbidden = (error: unknown) => error instanceof ProblemError && error.code === "access.forbidden";
export function useLoad<T>(loader: () => Promise<T>) {
  const [state, setState] = useState<{ data?: T; error?: unknown; loader?: typeof loader; revision?: number }>({});
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let live = true;
    loader().then(
      (data) => {
        if (live) setState({ data, loader, revision });
      },
      (error) => {
        if (live) setState({ error, loader, revision });
      },
    );
    return () => {
      live = false;
    };
  }, [loader, revision]);
  const loading = state.loader !== loader || state.revision !== revision;
  return {
    data: state.data,
    error: loading ? undefined : state.error,
    loading,
    refresh: () => setRevision((v) => v + 1),
  };
}
export function LoadState({ loading, error, retry }: { loading: boolean; error: unknown; retry: () => void }) {
  const deny = useContext(DenyContext);
  const forbidden = isForbidden(error);
  useEffect(() => {
    if (forbidden) deny?.();
  }, [forbidden, deny]);
  if (forbidden) return <NoAccess />;
  if (error) return <ErrorState title={problemMessage(error)} onRetry={retry} />;
  if (loading)
    return (
      <p role="status" className="surface p-6 text-sm">
        Carregando registros…
      </p>
    );
  return null;
}
export function EditorSheet({
  title,
  description = "Preencha os dados e salve para concluir.",
  onClose,
  children,
}: {
  title: string;
  description?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const returnFocus = useRef<HTMLElement | null>(
    typeof document !== "undefined" ? (document.activeElement as HTMLElement) : null,
  );
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        className="overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-xl"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus.current?.focus();
        }}
      >
        <SheetHeader className="pr-12">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>{description}</SheetDescription>
        </SheetHeader>
        <div className="space-y-5 px-4 pb-8">{children}</div>
      </SheetContent>
    </Sheet>
  );
}
export type FieldSpec<T extends FieldValues> = {
  name: Path<T>;
  label: string;
  type?: string;
  help?: string;
  disabled?: boolean;
  options?: { value: string; label: string }[];
  format?: (value: string) => string;
};
export function ContractForm<I extends FieldValues, O extends FieldValues>({
  schema,
  defaults,
  fields,
  submit,
  children,
  submitLabel = "Salvar",
  onSuccess,
}: {
  schema: z.ZodType<O, I>;
  defaults: DefaultValues<I>;
  fields: FieldSpec<I>[];
  submit: (value: O) => Promise<unknown>;
  children?: (form: ReturnType<typeof useForm<I, unknown, O>>) => ReactNode;
  submitLabel?: string;
  onSuccess?: () => void;
}) {
  const form = useForm<I, unknown, O>({ resolver: zodResolver(schema), defaultValues: defaults });
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  return (
    <form
      method="post"
      noValidate
      autoComplete="off"
      className="space-y-5"
      onSubmit={form.handleSubmit(async (values) => {
        setError(undefined);
        setSaved(false);
        try {
          await submit(values);
          setSaved(true);
          onSuccess?.();
        } catch (cause) {
          setError(problemMessage(cause));
          for (const item of problemFieldErrors(cause)) form.setError(item.path as Path<I>, { message: item.message });
        }
      })}
    >
      {fields.map((spec) => (
        <FormField key={spec.name} control={form.control} name={spec.name} label={spec.label} help={spec.help}>
          {(field, a11y) =>
            spec.options ? (
              <select
                {...field}
                {...a11y}
                value={String(field.value ?? "")}
                disabled={spec.disabled}
                className={selectClass}
              >
                <option value="">Selecione</option>
                {spec.options.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            ) : (
              <Input
                {...field}
                {...a11y}
                value={String(field.value ?? "")}
                readOnly={spec.disabled}
                type={spec.type ?? "text"}
                onChange={(event) =>
                  field.onChange(
                    spec.type === "number"
                      ? event.target.value === ""
                        ? NaN
                        : event.target.valueAsNumber
                      : spec.format
                        ? spec.format(event.target.value)
                        : event.target.value,
                  )
                }
              />
            )
          }
        </FormField>
      ))}
      {children?.(form)}
      {Object.keys(form.formState.errors).length > 0 && (
        <div role="alert" className="text-sm text-danger">
          {Object.entries(form.formState.errors).map(([key, value]) => (
            <p key={key}>{typeof value?.message === "string" ? value.message : "Confira os campos destacados."}</p>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {saved && (
        <p role="status" className="text-sm text-success">
          Alterações salvas.
        </p>
      )}
      <Button type="submit" loading={form.formState.isSubmitting}>
        {submitLabel}
      </Button>
    </form>
  );
}
export function ConfirmAction({
  label,
  description,
  action,
  onDone,
  disabled = false,
  triggerId,
}: {
  label: string;
  description: string;
  action: () => Promise<unknown>;
  onDone: () => void;
  disabled?: boolean;
  triggerId?: string;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={trigger}
        id={triggerId}
        variant="outline"
        disabled={disabled}
        onClick={() => {
          setError(undefined);
          setOpen(true);
        }}
      >
        {label}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!busy) setOpen(value);
        }}
      >
        <DialogContent
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            trigger.current?.focus();
          }}
        >
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
          {error && (
            <p role="alert" className="text-danger">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>
              Cancelar
            </Button>
            <Button
              loading={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await action();
                  setOpen(false);
                  onDone();
                } catch (cause) {
                  setError(problemMessage(cause));
                } finally {
                  setBusy(false);
                }
              }}
            >
              Confirmar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
export function FilterSelect({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <label className="min-w-0 space-y-2 text-sm">
      <span>{label}</span>
      <select className={selectClass} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Todos</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}
export function useCursor<T extends { id: string }>(
  load: (cursor?: string) => Promise<{ items: T[]; nextCursor: string | null }>,
) {
  const [history, setHistory] = useState<(string | undefined)[]>([undefined]);
  const cursor = history[history.length - 1];
  const loader = useCallback(() => load(cursor), [load, cursor]);
  const result = useLoad(loader);
  return {
    ...result,
    page: history.length,
    hasPrevious: history.length > 1,
    previous: () => {
      if (!result.loading) setHistory((pages) => (pages.length > 1 ? pages.slice(0, -1) : pages));
    },
    next: () => {
      const nextCursor = result.data?.nextCursor;
      if (!result.loading && nextCursor)
        setHistory((pages) => (pages[pages.length - 1] === nextCursor ? pages : [...pages, nextCursor]));
    },
    first: () => setHistory([undefined]),
  };
}
