"use client";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { GROUPS } from "@/config/navigation";
import { FormProvider, useForm, useFormContext, type FieldValues } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { ProblemError, problemFieldErrors } from "@/lib/api/problem";
import { PageHeader } from "@/components/ds/page-header";
import { EmptyState } from "@/components/ds/empty-state";
import { FormField } from "@/components/ds/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { createCatalogData } from "@/features/catalog/data";
import { createSuppliersData } from "@/features/suppliers/data";
import { createPurchasesData } from "./data";

export const selectClass =
  "h-11 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60";
export const dateLabel = (date: string | null) =>
  date
    ? new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC" }).format(
        new Date(date.length === 10 ? `${date}T12:00:00Z` : date),
      )
    : "Não informada";
export const dateTime = (date: string, timeZone: string) =>
  new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone }).format(new Date(date));
export const lockedMessage = "Fatores e faixa travados: cadastre uma apresentação nova para mudar";
export const splitMessage =
  "A soma dos pedidos deste fornecedor nesta unidade nos últimos 30 dias passa da alçada de quem aprova. Confira se o pedido não foi dividido";
export const approvalMessages = {
  author: "Você criou, editou ou submeteu este pedido: outra pessoa aprova",
  over_limit: "O total passa da sua alçada de aprovação",
  no_limit_configured: "Seu papel não tem alçada configurada. Peça ao administrador",
  no_permission: "Seu papel não permite aprovar pedidos",
};
export function useSupplies() {
  const session = useSession();
  return useMemo(
    () => ({
      catalog: createCatalogData(session),
      suppliers: createSuppliersData(session),
      purchases: createPurchasesData(session),
    }),
    [session],
  );
}
export function SupplyPage({
  title,
  permission,
  network = false,
  children,
}: {
  title: string;
  permission: C.PermissionCode;
  network?: boolean;
  children: ReactNode;
}) {
  const session = useSession();
  return (
    <div className="min-w-0 space-y-6">
      <PageHeader
        title={title}
        description="Suprimentos da rede Saúde Livre"
        breadcrumb={[{ label: GROUPS.supplies }, { label: title }]}
      />
      {(network ? session.networkPermissions : session.permissions).includes(permission) ? (
        <div
          key={`${session.tenant.id}:${session.user.id}:${session.activeUnitId}:${session.permissions.join()}:${session.networkPermissions.join()}`}
          className="space-y-6"
        >
          {children}
        </div>
      ) : (
        <EmptyState
          title="Você não tem acesso a esta área"
          description="Seu papel não permite acessar esta área. Procure o administrador da rede."
        />
      )}
    </div>
  );
}
export function Notice({ children }: { children: ReactNode }) {
  return <div className="rounded-lg border border-warning/40 bg-warning-soft p-4 text-sm text-warning">{children}</div>;
}
export function SupplyBadge({ children, warning = false }: { children: ReactNode; warning?: boolean }) {
  return (
    <Badge
      variant="secondary"
      className={`h-auto max-w-full whitespace-normal ${warning ? "bg-warning-soft text-warning" : "bg-info-soft text-info"}`}
    >
      {children}
    </Badge>
  );
}
export function SupplyError({ error, reload }: { error?: unknown; reload?: () => void }) {
  if (!error) return null;
  const code = error instanceof ProblemError ? error.code : "internal_error";
  return (
    <div role="alert" className="space-y-3 rounded-lg border border-danger/40 bg-danger-soft p-4 text-sm text-danger">
      <p>{C.problemCodeInfo(code).message}</p>
      {error instanceof ProblemError && error.problem.detail && <p>{error.problem.detail}</p>}
      {reload && (
        <Button variant="outline" onClick={reload}>
          Recarregar
        </Button>
      )}
    </div>
  );
}
/** Devolve o foco a quem abriu a janela; se ele saiu da tela, à gaveta de baixo ou ao título da página. */
export function restoreFocus(origin: HTMLElement | null, options?: FocusOptions) {
  if (origin?.isConnected && origin !== document.body && !origin.matches(":disabled")) {
    origin.focus(options);
    return;
  }
  // Com uma gaveta ainda aberta por baixo, o foco fica nela: atrás dela, a página está fora do alcance do teclado.
  const layer = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][data-state="open"]')).at(-1);
  const fallback =
    Array.from((layer ?? document).querySelectorAll<HTMLElement>("[data-supply-result]")).find(
      (el) => el.textContent,
    ) ??
    layer ??
    document.querySelector<HTMLElement>("main h1, h1");
  if (fallback) {
    fallback.tabIndex = -1;
    fallback.focus();
  }
}
function useFocusAfterUpdate(data: unknown) {
  const pending = useRef<{ origin: HTMLElement | null } | null>(null);
  useEffect(() => {
    const update = pending.current;
    pending.current = null;
    if (!update?.origin || (update.origin.isConnected && !update.origin.matches(":disabled"))) return;
    // Uma tela pode ter devolvido o foco a outro controle enquanto a consulta terminava.
    const current = document.activeElement;
    if (
      current &&
      current !== document.body &&
      current !== document.documentElement &&
      current.isConnected &&
      !current.matches(":disabled")
    )
      return;
    restoreFocus(update.origin);
  }, [data]);
  return useCallback(() => {
    pending.current = { origin: document.activeElement instanceof HTMLElement ? document.activeElement : null };
  }, []);
}
export function useDebounced<T>(value: T, delay = 300) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}
export function useLoad<T>(loader: () => Promise<T>) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{ data?: T; error?: unknown; loader?: typeof loader; revision?: number }>({});
  const preserveFocusAfterUpdate = useFocusAfterUpdate(state);
  useEffect(() => {
    let live = true;
    loader().then(
      (data) => {
        if (live) {
          preserveFocusAfterUpdate();
          setState({ data, loader, revision });
        }
      },
      (error) => {
        if (live)
          setState((previous) => ({
            data: previous.loader === loader ? previous.data : undefined,
            error,
            loader,
            revision,
          }));
      },
    );
    return () => {
      live = false;
    };
  }, [loader, revision, preserveFocusAfterUpdate]);
  const current = state.loader === loader && state.revision === revision;
  return {
    data: state.loader === loader ? state.data : undefined,
    error: current ? state.error : undefined,
    loading: !current,
    reload: useCallback(() => setRevision((r) => r + 1), []),
  };
}
export function useCursor<T extends { id: string }>(
  loader: (cursor?: string) => Promise<{ items: T[]; nextCursor: string | null }>,
) {
  const [revision, setRevision] = useState(0);
  const identity = useMemo(() => ({ loader, revision }), [loader, revision]);
  const liveIdentity = useRef(identity);
  useEffect(() => {
    liveIdentity.current = identity;
  }, [identity]);
  const [state, setState] = useState<{
    identity?: typeof identity;
    items: T[];
    next: string | null;
    error?: unknown;
    busy: boolean;
  }>({ items: [], next: null, busy: true });
  const preserveFocusAfterUpdate = useFocusAfterUpdate(state);
  useEffect(() => {
    let live = true;
    loader().then(
      (page) => {
        if (live) {
          preserveFocusAfterUpdate();
          setState({ identity, items: page.items, next: page.nextCursor, busy: false });
        }
      },
      (error) => {
        if (live)
          setState((previous) => ({
            items: previous.identity?.loader === loader ? previous.items : [],
            next: previous.identity?.loader === loader ? previous.next : null,
            identity,
            error,
            busy: false,
          }));
      },
    );
    return () => {
      live = false;
    };
  }, [identity, loader, preserveFocusAfterUpdate]);
  const current = state.identity === identity;
  const inFlight = useRef(false);
  async function more() {
    if (!current || !state.next || state.busy || inFlight.current) return;
    inFlight.current = true;
    setState((s) => ({ ...s, busy: true, error: undefined }));
    try {
      const page = await loader(state.next);
      if (liveIdentity.current === identity)
        setState((s) => ({
          identity,
          items: [...s.items, ...page.items.filter((item) => !s.items.some((old) => old.id === item.id))],
          next: page.nextCursor,
          busy: false,
        }));
    } catch (error) {
      if (liveIdentity.current === identity) setState((s) => ({ ...s, error, busy: false }));
    } finally {
      inFlight.current = false;
    }
  }
  return {
    items: state.identity?.loader === loader ? state.items : [],
    next: current ? state.next : null,
    error: current ? state.error : undefined,
    busy: !current || state.busy,
    more,
    reload: useCallback(() => setRevision((r) => r + 1), []),
  };
}
export function ListState({
  list,
  empty = { title: "Nenhum registro encontrado", description: "Revise os filtros ou cadastre um novo registro." },
}: {
  empty?: { title: string; description: string };
  list: { items: unknown[]; busy: boolean; error?: unknown; next: string | null; more: () => void; reload: () => void };
}) {
  return (
    <>
      <SupplyError error={list.error} reload={list.reload} />
      <p role="status" className="text-sm text-muted-foreground">
        {list.busy
          ? "Carregando registros…"
          : `${list.items.length} ${list.items.length === 1 ? "registro carregado" : "registros carregados"}`}
      </p>
      {!list.busy && !list.error && !list.items.length && (
        <EmptyState title={empty.title} description={empty.description} />
      )}
      {list.next && (
        <Button variant="outline" loading={list.busy} onClick={list.more}>
          Carregar mais
        </Button>
      )}
    </>
  );
}
export function Modal({
  title,
  description = "Confira os dados antes de confirmar.",
  wide = false,
  onClose,
  children,
}: {
  title: string;
  description?: string;
  /** Duas colunas no computador (o documento ao lado dos campos): ocupa quase a tela, e o clique fora não fecha. */
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const [focus] = useState(() => (typeof document === "undefined" ? null : (document.activeElement as HTMLElement)));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className={`max-h-[90dvh] overflow-y-auto ${wide ? "sm:max-w-3xl lg:max-w-6xl" : "sm:max-w-2xl"}`}
        onInteractOutside={wide ? (e) => e.preventDefault() : undefined}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          restoreFocus(focus);
        }}
      >
        <DialogTitle className="pr-8">{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
        {children}
      </DialogContent>
    </Dialog>
  );
}
export function SupplyForm<S extends z.ZodType>({
  schema,
  defaults,
  onSave,
  children,
  label = "Salvar",
  onReload,
  disabled = false,
  preventUnchanged = false,
  savedMessage = "Alterações salvas com sucesso.",
}: {
  schema: S;
  defaults: FieldValues;
  onSave: (data: z.output<S>) => Promise<unknown>;
  children: ReactNode;
  label?: string;
  onReload?: () => void;
  disabled?: boolean;
  preventUnchanged?: boolean;
  /** O aviso depois do envio. Vazio quando o passo só abre a confirmação e nada foi salvo ainda. */
  savedMessage?: string;
}) {
  const form = useForm({ defaultValues: defaults });
  const [error, setError] = useState<unknown>();
  const [saved, setSaved] = useState(false);
  const latch = useRef(false);
  async function submit(values: FieldValues) {
    if (latch.current || disabled) return;
    latch.current = true;
    form.clearErrors();
    setError(undefined);
    setSaved(false);
    try {
      const parsed = schema.safeParse(values);
      if (!parsed.success) {
        for (const issue of parsed.error.issues)
          form.setError(issue.path.join(".") || "root", { message: issue.message });
        const first = parsed.error.issues[0]?.path.join(".");
        if (first) form.setFocus(first);
        return;
      }
      if (preventUnchanged) {
        const original = schema.safeParse(defaults);
        if (original.success && JSON.stringify(original.data) === JSON.stringify(parsed.data)) {
          form.setError("root", { message: "Nenhuma alteração para salvar" });
          return;
        }
      }
      await onSave(parsed.data);
      setSaved(true);
    } catch (err) {
      setError(err);
      for (const issue of problemFieldErrors(err)) form.setError(issue.path || "root", { message: issue.message });
      const first = problemFieldErrors(err)[0]?.path;
      if (first) form.setFocus(first);
    } finally {
      latch.current = false;
    }
  }
  return (
    <FormProvider {...form}>
      <form
        method="post"
        noValidate
        onSubmit={(event) => {
          void form.handleSubmit(submit)(event);
        }}
        className="space-y-5"
      >
        <SupplyError error={error} reload={onReload} />
        <fieldset disabled={form.formState.isSubmitting} className="min-w-0 space-y-5">
          {children}
        </fieldset>
        {form.formState.errors.root && (
          <p role="alert" className="text-sm text-danger">
            {String(form.formState.errors.root.message)}
          </p>
        )}
        <Button type="submit" loading={form.formState.isSubmitting} disabled={disabled}>
          {label}
        </Button>
        <p role="status" className="text-sm text-success">
          {saved ? savedMessage : ""}
        </p>
      </form>
    </FormProvider>
  );
}
export function Field({
  name,
  label,
  options,
  type = "text",
  disabled,
  readOnly,
  help,
  format,
  required,
  max,
}: {
  name: string;
  label: string;
  options?: Record<string, string>;
  type?: string;
  disabled?: boolean;
  readOnly?: boolean;
  help?: string;
  format?: (s: string) => string;
  required?: boolean;
  /** O último dia aceito num campo de data. */
  max?: string;
}) {
  const form = useFormContext();
  return (
    <FormField
      control={form.control}
      name={name}
      label={label}
      help={help ?? (type === "money" ? "Informe em reais, no formato 1.234,50." : undefined)}
    >
      {(field, a11y) =>
        options ? (
          <select
            {...field}
            {...a11y}
            value={String(field.value ?? "")}
            className={selectClass}
            disabled={disabled}
            aria-required={required}
            onChange={(e) => field.onChange(e.target.value)}
          >
            <option value="">Selecione</option>
            {Object.entries(options).map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </select>
        ) : type === "textarea" ? (
          <Textarea {...field} {...a11y} value={String(field.value ?? "")} readOnly={readOnly} disabled={disabled} />
        ) : (
          <Input
            {...field}
            {...a11y}
            value={String(field.value ?? "")}
            type={type === "money" ? "text" : type}
            inputMode={type === "money" ? "decimal" : undefined}
            step={type === "number" ? "any" : undefined}
            max={max}
            disabled={disabled}
            readOnly={readOnly}
            aria-required={required}
            onChange={(e) =>
              field.onChange(
                type === "number"
                  ? e.target.value === ""
                    ? null
                    : Number(e.target.value)
                  : format
                    ? format(e.target.value)
                    : e.target.value,
              )
            }
          />
        )
      }
    </FormField>
  );
}
export function Filter({
  label,
  value,
  onChange,
  options,
  type = "text",
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options?: Record<string, string>;
  type?: string;
}) {
  return (
    <label className="grid min-w-0 gap-2 text-sm font-medium">
      {label}
      {options ? (
        <select className={selectClass} value={value} onChange={(e) => onChange(e.target.value)}>
          {Object.entries(options).map(([v, t]) => (
            <option key={v} value={v}>
              {t}
            </option>
          ))}
        </select>
      ) : (
        <Input type={type} value={value} onChange={(e) => onChange(e.target.value)} />
      )}
    </label>
  );
}
export const statuses = { active: "Ativas", inactive: "Desativadas", "": "Todas" };
export async function allPages<T>(loader: (cursor?: string) => Promise<{ items: T[]; nextCursor: string | null }>) {
  const items: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await loader(cursor);
    items.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return items;
}
