"use client";
import Link from "next/link";
import { StockTabs, UnitGuard } from "./workspace/navigation";
import { useWorkspace } from "./workspace/rollout";
import { useStockLocation } from "./center/url";
import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { useFormContext, type FieldValues } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { createStockData } from "./data";
import { createColdChainData } from "./cold-chain-data";
import { SupplyPage, SupplyForm, dateTime } from "@/features/purchases/shared";
export * from "@/features/purchases/shared";
export { formatMoney, moneyInput, brazilianMoneySchema } from "@/features/purchases/money";
export const temperatureLabel = (n: number) =>
  new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(n);
export const doseLabel = (n: number) => `${new Intl.NumberFormat("pt-BR").format(n)} doses`;
import { stockLinks } from "./workspace/links";
export { stockLinks };
export function StockPage({
  title,
  children,
  permission = "stock.read",
  network = false,
  ownHeading = false,
}: {
  title: string;
  children: ReactNode;
  permission?: C.PermissionCode;
  network?: boolean;
  /** A tela traz o próprio título, com a ação principal ao lado. */
  ownHeading?: boolean;
}) {
  const session = useSession();
  const { pathname, params } = useStockLocation();
  const view = useWorkspace();
  const can = (code: C.PermissionCode) => session.permissions.includes(code);
  // No celular a navegação rola para o lado: a aba da página atual fica à vista.
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const box = nav.current,
      link = box?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!box || !link) return;
    const b = box.getBoundingClientRect(),
      l = link.getBoundingClientRect();
    if (l.left < b.left || l.right > b.right) box.scrollLeft += l.left - b.left - (b.width - l.width) / 2;
  }, [pathname]);
  if (view.enabled && (network ? session.networkPermissions : session.permissions).includes(permission)) {
    const home = title === "Central do estoque";
    return (
      <div
        data-stock-page
        key={[
          session.tenant.id,
          session.user.id,
          session.activeUnitId,
          ...session.permissions,
          "network",
          ...session.networkPermissions,
        ].join(":")}
        className="min-w-0 space-y-5"
      >
        <UnitGuard />
        <StockTabs />
        {!ownHeading && (!home || params.get("painel") === "indicadores") && (
          <div className="flex items-center gap-4">
            <Link href="/estoque" className="text-sm text-link hover:underline">
              Estoque
            </Link>
            <span aria-hidden="true" className="text-muted-foreground">
              /
            </span>
            <h1 className="text-xl font-bold tracking-tight">{home ? "Indicadores e resumo diário" : title}</h1>
          </div>
        )}
        {children}
      </div>
    );
  }
  return (
    <SupplyPage title={title} permission={permission} network={network}>
      {view.available && title === "Central do estoque" && (
        <button className="rounded-lg border bg-card px-3 py-2 text-sm text-link" onClick={view.toggle}>
          Usar nova central
        </button>
      )}
      <nav
        ref={nav}
        aria-label="Estoque"
        className="flex max-w-full gap-4 overflow-x-auto rounded-xl border bg-card p-3 lg:flex-wrap print:hidden"
      >
        {stockLinks.map((group) => (
          <div key={group.label} className="shrink-0 space-y-2">
            <p className="px-2 text-xs font-semibold text-muted-foreground">{group.label}</p>
            <div className="flex gap-1">
              {group.links
                .filter(([path]) =>
                  path === "/rentabilidade" || path === "/custo-medio"
                    ? can("stock.costs.read")
                    : path === "/margens"
                      ? can("stock.costs.read") || session.networkPermissions.includes("sales.prices.manage")
                      : path === "/codigos-do-fornecedor"
                        ? session.networkPermissions.includes("stock.catalog.manage")
                        : can(path === "/saldo-inicial" ? "stock.receive" : "stock.read"),
                )
                .map(([path, label]) => {
                  const current = pathname === `/estoque${path}`;
                  return (
                    <Link
                      key={path}
                      href={`/estoque${path}`}
                      aria-current={current ? "page" : undefined}
                      className={`whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring ${current ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}
                    >
                      {label}
                    </Link>
                  );
                })}
            </div>
          </div>
        ))}
      </nav>
      {children}
    </SupplyPage>
  );
}
export function useStock() {
  const session = useSession();
  return useMemo(
    () => ({
      session,
      stock: createStockData(session),
      cold: createColdChainData(session),
      unitId: session.activeUnitId!,
      can: (permission: C.PermissionCode) => session.permissions.includes(permission),
      timezone: session.units.find((u) => u.id === session.activeUnitId)?.timezone ?? "America/Maceio",
    }),
    [session],
  );
}
export function Stamp({ value }: { value: C.PersonStamp }) {
  const { timezone } = useStock();
  return (
    <span>
      {value.name} · {dateTime(value.at, timezone)}
    </span>
  );
}
export function Check({ name, label }: { name: string; label: string }) {
  const { register, getFieldState, formState } = useFormContext();
  const error = getFieldState(name, formState).error;
  return (
    <div>
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          className="mt-1 size-4 accent-primary"
          {...register(name)}
          aria-invalid={!!error}
          aria-describedby={error ? `${name}-error` : undefined}
        />
        {label}
      </label>
      {error && (
        <p id={`${name}-error`} role="alert" className="text-sm text-danger">
          {error.message}
        </p>
      )}
    </div>
  );
}
export function StockForm<S extends z.ZodType>({
  schema,
  defaults,
  onSave,
  children,
  label = "Confirmar",
  confirmationUnit,
  disabled,
}: {
  schema: S;
  defaults: FieldValues;
  onSave: (data: z.output<S>) => Promise<unknown>;
  children: ReactNode;
  label?: string;
  disabled?: boolean;
  confirmationUnit?: string;
}) {
  const session = useSession();
  const unitId = session.activeUnitId;
  const view = useWorkspace();
  const confirmed = z.unknown().transform((value, ctx): z.output<S> => {
    const confirmation = z
      .object({ confirmation: z.literal(true, { error: "Confirme os dados antes de continuar" }) })
      .safeParse(value);
    const parsed = schema.safeParse(value);
    for (const result of [confirmation, parsed])
      if (!result.success)
        for (const issue of result.error.issues)
          ctx.addIssue({ code: "custom", path: issue.path, message: issue.message });
    return parsed.success && confirmation.success ? parsed.data : z.NEVER;
  });
  return (
    <SupplyForm
      schema={confirmed}
      defaults={{ ...defaults, confirmation: false }}
      onSave={(value) => onSave(value)}
      label={label}
      disabled={disabled}
    >
      <fieldset disabled={disabled} className="min-w-0 space-y-5">
        {children}
        {view.enabled && (
          <p className="rounded-lg bg-muted p-3 text-sm">
            Unidade ·{" "}
            <strong>{session.units.find((u) => u.id === (confirmationUnit ?? defaults.unitId ?? unitId))?.name}</strong>
          </p>
        )}
        <Check name="confirmation" label="Conferi os dados e confirmo esta operação" />
      </fieldset>
    </SupplyForm>
  );
}
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="surface min-w-0 space-y-4 p-4 sm:p-6">
      <h2 className="text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}
export function Result({ children, focusKey }: { children?: ReactNode; focusKey?: unknown }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focusKey) return;
    // O diálogo restaura o foco ao desmontar; anuncie o resultado depois dessa restauração.
    const timer = setTimeout(() => ref.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [focusKey]);
  return (
    <div ref={ref} data-supply-result role="status" tabIndex={-1} className="text-sm text-success">
      {children}
    </div>
  );
}
export function LoadState({ state }: { state: { loading: boolean; error?: unknown; reload: () => void } }) {
  return (
    <>
      <LoadError error={state.error} reload={state.reload} />
      <p role="status">{state.loading ? "Carregando dados…" : ""}</p>
    </>
  );
}
import { SupplyError as LoadError } from "@/features/purchases/shared";
export function Table({
  caption,
  labels,
  amounts = false,
  children,
}: {
  caption: string;
  labels: string[];
  /** Da segunda coluna em diante só há valores: o título acompanha o alinhamento deles, à direita. */
  amounts?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      role="region"
      aria-label={caption}
      tabIndex={0}
      // "relative": os textos sr-only (posição absoluta) das células ficam presos à rolagem da tabela e não alargam a
      // página (o "—" com o motivo da rentabilidade, por exemplo).
      className="relative overflow-x-auto focus-visible:outline-2 focus-visible:outline-ring"
    >
      <table className="w-full text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {labels.map((l, i) => (
              <th
                scope="col"
                key={l}
                className={`border-b p-3 font-medium text-muted-foreground ${amounts && i > 0 ? "text-right" : ""}`}
              >
                {l}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="[&_td]:border-b [&_td]:p-3 [&_td]:align-top">{children}</tbody>
      </table>
    </div>
  );
}
export const optionsFor = (rows: { id: string; tradeName?: string; name?: string }[]) =>
  Object.fromEntries(rows.map((r) => [r.id, r.tradeName ?? r.name ?? r.id]));

export const timeLabel = (value: string, timeZone: string) =>
  new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone }).format(new Date(value));
