"use client";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  CalendarCheck2,
  ChevronLeft,
  ChevronRight,
  Clock3,
  CloudOff,
  FileWarning,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Syringe,
  WalletCards,
  X,
} from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Filter } from "@/features/finance/shared";
import { useAutoRefresh } from "@/features/stock/center/common";
import { allPages, formatMoney, useCommerce, useLoad, useDebounced, SupplyError, LoadState } from "./shared";
import { useQueueFilters } from "./desk-filters";
import {
  type Filters,
  searchDesk,
  primaryAction,
  pdvAction,
  applicationText,
  integrationText,
  paymentText,
} from "./desk-model";
import { usePdv } from "./rollout";
import { ProblemError } from "@/lib/api/problem";
import { DeskPanel } from "./desk-panel";
import { useTill, canReceive } from "./till";

const cards = [
  [
    "today",
    "Atendimentos de hoje",
    CalendarCheck2,
    "bg-sky-500/10 text-sky-700 dark:text-sky-300",
    "Vendas criadas e horários de hoje ainda sem venda",
  ],
  [
    "open",
    "Vendas a receber",
    WalletCards,
    "bg-amber-500/10 text-amber-800 dark:text-amber-300",
    "Confirmadas com saldo no balcão",
  ],
  [
    "room",
    "Aplicações aguardando",
    Syringe,
    "bg-teal-500/10 text-teal-800 dark:text-teal-300",
    "Vendas com dose imediata ou agendada para hoje",
  ],
  [
    "issues",
    "Pendências de integração",
    FileWarning,
    "bg-rose-500/10 text-rose-700 dark:text-rose-300",
    "Vendas com erro, prazo crítico ou emissão desligada",
  ],
] as const;
const shortcuts = [
  ["today", "Hoje"],
  ["open", "Em aberto"],
  ["late", "Sem pagamento há mais de 24 h"],
  ["issues", "Com pendência"],
] as const;
type Row = C.SalesDeskRow;
type Selected = { row: Row; pay: boolean };
const grid =
  "grid items-center gap-x-3 gap-y-2 px-4 py-3 grid-cols-[minmax(0,1fr)_auto] @[790px]:grid-cols-[minmax(0,1fr)_auto_minmax(0,1.4fr)_9rem] @[1020px]:grid-cols-[minmax(0,1.35fr)_auto_minmax(0,2.55fr)_9.5rem]";
function Status({
  title,
  children,
  warn,
  good,
}: {
  title: string;
  children: ReactNode;
  warn?: boolean;
  good?: boolean;
}) {
  return (
    <span className="flex min-w-0 items-baseline gap-1.5 text-xs">
      <span
        aria-hidden
        className={`size-1.5 shrink-0 self-start rounded-full mt-1.5 ${warn ? "bg-amber-500" : good ? "bg-emerald-600" : "bg-slate-400"}`}
      />
      <span>
        <span className="text-muted-foreground @[1020px]:sr-only">{title} </span>
        {children}
      </span>
    </span>
  );
}
function CompanyFilter({ value, change }: { value?: string; change: (value: string) => void }) {
  const { companies } = useCommerce();
  const state = useLoad(useCallback(() => allPages((cursor) => companies.companies({ cursor })), [companies]));
  return (
    <div>
      <LoadState state={state} />
      <Filter
        label="Empresa"
        emptyLabel="Todas as empresas"
        value={value ?? ""}
        onChange={change}
        options={Object.fromEntries((state.data ?? []).map((c) => [c.id, c.corporateName]))}
      />
    </div>
  );
}
export function DeskQueue() {
  const { session, can, timezone, sales, unitId } = useCommerce(),
    till = useTill();
  const pdv = usePdv();
  const [view, setView] = useQueueFilters(),
    { filters: q, advanced } = view;
  const [selected, setSelected] = useState<Selected>();

  const query = useDebounced(q, 200);
  const busy = query !== q;
  const search = useRef<HTMLInputElement>(null);
  const last = useRef<HTMLElement | null>(null);
  const focus = useRef(view.focus);
  const abort = useRef<AbortController | null>(null);
  const invalid = !!q.from && !!q.to && q.from > q.to;
  const state = useLoad(
    useCallback(() => {
      abort.current?.abort();
      const controller = new AbortController();
      abort.current = controller;
      if (query.from && query.to && query.from > query.to) return Promise.resolve(undefined);
      return searchDesk(session, query, controller.signal);
    }, [query, session]),
  );
  const alerts = useLoad(useCallback(() => sales.alerts({ unitId }), [sales, unitId]));
  const reloadRows = state.reload,
    reloadAlerts = alerts.reload;
  const reload = useCallback(() => {
    reloadRows();
    reloadAlerts();
  }, [reloadRows, reloadAlerts]);
  useAutoRefresh(reload, !selected);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        !selected &&
        e.key === "/" &&
        !e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !(e.target as HTMLElement)?.closest("input,textarea,select,[contenteditable=true],[role=combobox]")
      ) {
        e.preventDefault();
        search.current?.focus();
      }
    };
    const refresh = () => {
      if (!document.hidden && !selected) reload();
    };
    window.addEventListener("keydown", key);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [selected, reload]);
  useEffect(() => () => abort.current?.abort(), []);
  // "Próximo atendimento" volta com a busca pronta para a próxima pessoa.
  const { search: ready } = view;
  useEffect(() => {
    if (!ready) return;
    search.current?.focus();
    setView((prev) => ({ ...prev, search: undefined }));
  }, [ready, setView]);
  const page = state.data;
  useEffect(() => {
    if (page && focus.current) {
      const target = document.getElementById("atendimento-" + focus.current);
      if (target) {
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: "nearest" });
      }
      focus.current = undefined;
    }
  }, [page]);
  const change = (v: Filters) =>
    setView((prev) => ({ ...prev, focus: undefined, filters: { ...prev.filters, offset: 0, ...v } }));
  const clear = () => {
    setView({ filters: {} });
    search.current?.focus();
  };
  const quick = (value: Filters["quick"]) => change({ quick: q.quick === value ? undefined : value });
  const offset = q.offset ?? 0;
  const select = (row: Row, pay = false) => {
    last.current = document.activeElement as HTMLElement;
    setView((prev) => ({ ...prev, focus: row.id }));
    setSelected({ row, pay });
  };
  const dt = (at: string, full = false) =>
    new Intl.DateTimeFormat("pt-BR", {
      timeZone: timezone,
      hour: "2-digit",
      minute: "2-digit",
      ...(full ? { day: "2-digit", month: "2-digit" } : { second: "2-digit" }),
    }).format(new Date(at));
  const restricted = !can("fiscal.read") && !can("applications.read");
  const denied = state.error instanceof ProblemError && state.error.status === 403;
  // Sem conexão, a última fila lida continua à vista no PDV. Cada ação relê a venda antes de gravar.
  const kept = pdv && !denied && !!page;
  const filtered = Object.entries(q).some(([k, v]) => k !== "offset" && !!v && v !== "all");
  return (
    <div className="@container space-y-3 pb-6">
      <div
        role="group"
        aria-label="Indicadores da fila"
        className={
          pdv
            ? "grid grid-cols-2 gap-1.5 @[720px]:grid-cols-4"
            : "grid grid-cols-2 gap-2 @[720px]:grid-cols-4 @[880px]:gap-3"
        }
      >
        {cards.map(([key, label, Icon, color, description]) => {
          const hidden = key === "issues" && restricted;
          return (
            <button
              key={key}
              type="button"
              onClick={() => quick(key)}
              aria-pressed={q.quick === key}
              disabled={hidden}
              title={hidden ? "Acesso restrito" : description}
              className={
                pdv
                  ? "flex min-h-11 items-center gap-2 rounded-lg border bg-card px-2.5 py-1.5 text-left transition hover:border-primary/60 focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-70 aria-pressed:border-primary aria-pressed:ring-1 aria-pressed:ring-primary"
                  : "flex min-h-20 flex-row items-center justify-center gap-2 rounded-xl border bg-card p-2 sm:p-3 text-left shadow-xs transition hover:border-primary/60 focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-70 aria-pressed:border-primary aria-pressed:ring-1 aria-pressed:ring-primary @[880px]:flex-row @[880px]:items-center @[880px]:justify-start @[880px]:gap-3 @[880px]:p-4"
              }
            >
              {pdv ? (
                <>
                  <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 text-xs font-medium">{label}</span>
                  <strong className="text-base tabular-nums">
                    {hidden ? <span className="text-xs">Restrito</span> : (page?.[key] ?? "—")}
                  </strong>
                </>
              ) : (
                <>
                  <span className={`grid size-7 shrink-0 place-items-center rounded-lg @[880px]:size-10 ${color}`}>
                    <Icon aria-hidden className="size-5" />
                  </span>
                  <span className="flex flex-col gap-0.5">
                    <span className="text-xs font-medium text-muted-foreground">{label}</span>
                    <strong className="text-xl leading-6 tracking-tight tabular-nums">
                      {hidden ? <span className="text-sm">Restrito</span> : (page?.[key] ?? "—")}
                    </strong>
                  </span>
                </>
              )}
            </button>
          );
        })}
      </div>
      <section aria-label="Fila de atendimentos" className="rounded-xl border bg-card shadow-xs">
        <div className="space-y-2.5 p-3 @[640px]:p-4">
          <div className="flex gap-2">
            <div className="relative min-w-0 flex-1">
              <Search aria-hidden className="absolute top-3 left-3 size-4 text-muted-foreground" />
              <Input
                ref={search}
                type="search"
                aria-label="Buscar atendimento"
                aria-keyshortcuts="/"
                autoComplete="off"
                value={q.text ?? ""}
                maxLength={90}
                onChange={(e) => change({ text: e.target.value || undefined })}
                placeholder="Buscar…"
                title="Venda, pagador, beneficiário, agendamento ou empresa"
                className="h-10 ps-9 pe-9 text-sm @[640px]:placeholder:text-transparent"
              />
              {!q.text && (
                <span
                  aria-hidden
                  className="pointer-events-none absolute top-2.5 left-9 hidden text-sm text-muted-foreground @[640px]:block"
                >
                  Venda, pagador, beneficiário, agendamento ou empresa
                </span>
              )}
              {!q.text && (
                <kbd className="absolute end-2 top-2 hidden rounded border px-2 py-0.5 text-xs text-muted-foreground @[640px]:block">
                  /
                </kbd>
              )}
            </div>
            <Button
              variant="outline"
              className="min-h-10"
              aria-expanded={!!advanced}
              aria-controls="desk-filters"
              onClick={() => setView((prev) => ({ ...prev, advanced: !advanced }))}
            >
              <SlidersHorizontal aria-hidden />
              Filtros{q.from || q.to || q.status || q.payment || q.companyId ? " •" : ""}
            </Button>
            <Button
              variant="outline"
              className="size-10"
              aria-label="Atualizar fila"
              title="Atualizar fila"
              onClick={reload}
            >
              <RefreshCw aria-hidden className={state.loading ? "animate-spin motion-reduce:animate-none" : ""} />
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {shortcuts.map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={q.quick === key}
                disabled={key === "issues" && restricted}
                onClick={() => quick(key)}
                className="min-h-8 rounded-full border px-3 py-1 text-xs font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60 aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground"
              >
                {label}
              </button>
            ))}
            {filtered && (
              <button onClick={clear} className="inline-flex min-h-8 items-center gap-1 px-2 text-xs underline">
                <X className="size-3" aria-hidden />
                Limpar tudo
              </button>
            )}
          </div>
          <div hidden={!advanced} id="desk-filters">
            {advanced && (
              <div className="flex flex-wrap items-end gap-3 rounded-lg bg-muted/40 p-3 [&>div]:min-w-36 [&>div]:flex-1">
                <fieldset className="flex min-w-0 flex-wrap gap-2">
                  <legend className="sr-only">Período</legend>
                  <Filter
                    type="date"
                    label="De"
                    value={q.from ?? ""}
                    onChange={(v) => change({ from: v || undefined })}
                  />
                  <Filter type="date" label="Até" value={q.to ?? ""} onChange={(v) => change({ to: v || undefined })} />
                </fieldset>
                <Filter
                  label="Situação"
                  value={q.status ?? ""}
                  options={{ "": "Todas", ...C.SALE_STATUS_LABELS }}
                  onChange={(v) => change({ status: v ? C.SaleStatusSchema.parse(v) : undefined })}
                />
                <Filter
                  label="Pagamento"
                  value={q.payment ?? ""}
                  options={{ "": "Todos", ...C.SALE_PAYMENT_STATUS_LABELS }}
                  onChange={(v) => change({ payment: v ? C.SalePaymentStatusSchema.parse(v) : undefined })}
                />
                {can("companies.read") && (
                  <CompanyFilter value={q.companyId} change={(v) => change({ companyId: v || undefined })} />
                )}
              </div>
            )}
          </div>
          {invalid && (
            <p role="alert" className="text-sm text-danger">
              A data final precisa ser igual ou posterior à inicial.
            </p>
          )}
          <div className="flex flex-wrap justify-between gap-1 text-xs text-muted-foreground">
            <span aria-live="polite">
              {page && !busy ? `${page.total} ${page.total === 1 ? "atendimento" : "atendimentos"}` : "Atendimentos"} ·{" "}
              {q.from || q.to
                ? `${q.from?.split("-").reverse().join("/") ?? "Início"} a ${q.to?.split("-").reverse().join("/") ?? "sem limite"}`
                : q.quick === "today"
                  ? "Hoje"
                  : "Todo o período"}{" "}
              {q.quick &&
                q.quick !== "today" &&
                " · " + (cards.find((c) => c[0] === q.quick)?.[4] ?? "Sem pagamento há mais de 24 h")}
            </span>
            {page && (
              <span className="inline-flex items-center gap-1">
                <Clock3 className="size-3.5" aria-hidden />
                Atualizado às {dt(page.asOf)}
              </span>
            )}
          </div>
        </div>
        {state.error !== undefined && (
          <div role="alert" className="space-y-2 border-t p-4 text-sm">
            <p className="flex items-center gap-2">
              <CloudOff className="size-4" aria-hidden />
              {denied && pdv
                ? "Acesso restrito. Seu papel não consulta a fila desta unidade."
                : kept
                  ? `Sem conexão com o sistema. Esta é a fila das ${dt(page.asOf)}.`
                  : "Fila sem atualização. Confira a conexão antes de receber."}
            </p>
            {!(denied && pdv) && <SupplyError error={state.error} />}
            <Button variant="outline" onClick={reload}>
              Tentar novamente
            </Button>
          </div>
        )}
        {state.loading && !page && (
          <p role="status" className="p-5 text-sm">
            Consultando atendimentos…
          </p>
        )}
        {page && !busy && !invalid && (!state.error || kept) && (
          <div aria-busy={state.loading}>
            {!page.rows.length ? (
              <div className="space-y-2 border-t p-5 text-center text-sm">
                <p className="font-semibold">
                  {filtered ? "Nenhum atendimento com estes filtros" : "Nenhum atendimento na fila"}
                </p>
                {filtered || offset > 0 ? (
                  <Button variant="outline" onClick={clear}>
                    Ver todos
                  </Button>
                ) : (
                  can("sales.write") && (
                    <Link className="underline" href="/vendas/nova">
                      Iniciar primeira venda
                    </Link>
                  )
                )}
              </div>
            ) : (
              <>
                <div
                  className={
                    grid + " hidden border-y bg-muted/45 text-xs font-medium text-muted-foreground @[790px]:grid"
                  }
                  aria-hidden
                >
                  <span>Atendimento</span>
                  <span className="min-w-24 text-right">Total / saldo</span>
                  <span className="@[1020px]:hidden">Situações</span>
                  <span className="hidden grid-cols-4 gap-2 @[1020px]:grid">
                    <span>Pagamento</span>
                    <span>Aplicação</span>
                    <span>NFS-e</span>
                    <span>RNDS</span>
                  </span>
                  <span className="text-right">Próxima ação</span>
                </div>
                <ul className="divide-y">
                  {page.rows.map((r) => {
                    const a = pdv ? pdvAction(r, session) : primaryAction(r, session);
                    const label = r.appointment
                      ? "Agendamento"
                      : r.number
                        ? "Venda " + r.number
                        : r.status === "discarded"
                          ? "Descartada"
                          : r.status === "awaiting_approval"
                            ? "Em aprovação"
                            : "Rascunho";
                    return (
                      <li key={r.id} className={grid + " text-sm hover:bg-muted/30 focus-within:bg-muted/30"}>
                        <button
                          type="button"
                          onClick={() => select(r)}
                          id={"atendimento-" + r.id}
                          className="min-w-0 rounded text-left focus-visible:outline-2 focus-visible:outline-ring"
                        >
                          <span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                            <span className="font-semibold text-foreground">{label}</span>
                            {dt(r.at, true)}
                          </span>
                          <span className="block truncate font-medium">{r.name}</span>
                          <span className="block truncate text-xs text-muted-foreground">{r.items}</span>
                        </button>
                        <div className="min-w-24 text-right tabular-nums">
                          <strong className="font-semibold">{r.total ? formatMoney(r.total) : "—"}</strong>
                          {r.balance && r.status === "confirmed" && (
                            <p className="text-xs text-muted-foreground">
                              {C.moneyToCents(r.balance) > 0n
                                ? "Falta " + formatMoney(r.balance)
                                : r.payment === "paid"
                                  ? "Quitada"
                                  : "Sem saldo"}
                            </p>
                          )}
                        </div>
                        <div className="col-span-2 grid grid-cols-2 gap-1.5 @[790px]:col-span-1 @[1020px]:grid-cols-4">
                          <Status
                            title={r.status === "confirmed" ? "Pagamento" : "Venda"}
                            good={r.payment === "paid"}
                            warn={r.status === "awaiting_approval"}
                          >
                            {paymentText(r)}
                          </Status>
                          <Status title="Aplicação" good={!!r.applied && !r.planned}>
                            {applicationText(r)}
                          </Status>
                          <Status title="NFS-e" good={r.fiscal?.state === "authorized"} warn={r.fiscal?.attention}>
                            {integrationText(r, "fiscal", session)}
                          </Status>
                          <Status title="RNDS" good={r.rnds?.state === "confirmed"} warn={r.rnds?.attention}>
                            {integrationText(r, "rnds", session)}
                          </Status>
                        </div>
                        <div className="col-span-2 flex justify-end @[790px]:col-span-1">
                          {pdv && a.href ? (
                            <Button
                              asChild
                              variant={a.pay && canReceive(till) ? "default" : "outline"}
                              className="h-auto min-h-9 text-xs tabular-nums"
                            >
                              <Link
                                prefetch={false}
                                href={a.href}
                                onClick={() => setView((prev) => ({ ...prev, focus: r.id }))}
                              >
                                {a.text}
                                <ChevronRight aria-hidden />
                              </Link>
                            </Button>
                          ) : a.pay && typeof till === "object" && !till.mine && till.free ? (
                            <Button asChild variant="outline" className="h-auto min-h-9 text-xs">
                              <Link
                                href={`/caixa?receber=${r.id}&unidade=${unitId}`}
                                prefetch={false}
                                onClick={() => setView((prev) => ({ ...prev, focus: r.id }))}
                              >
                                Abrir e receber
                                <ChevronRight aria-hidden />
                              </Link>
                            </Button>
                          ) : a.href ? (
                            <Button asChild variant="outline" className="h-auto min-h-9 text-xs">
                              <Link
                                prefetch={false}
                                onClick={() => setView((prev) => ({ ...prev, focus: r.id }))}
                                href={a.href}
                              >
                                {a.text}
                                <ChevronRight aria-hidden />
                              </Link>
                            </Button>
                          ) : (
                            <Button
                              variant={a.pay && canReceive(till) ? "default" : "outline"}
                              className="h-auto min-h-9 text-xs"
                              onClick={() => select(r, !!a.pay)}
                            >
                              {a.pay && !canReceive(till) ? "Ver recebimento" : a.text}
                              <ChevronRight aria-hidden />
                            </Button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
            {(offset > 0 || page.total > 25) && (
              <div className="flex items-center justify-end gap-3 border-t p-3 text-sm">
                <Button
                  variant="outline"
                  disabled={offset === 0}
                  onClick={() => change({ offset: Math.max(0, offset - 25) })}
                >
                  <ChevronLeft />
                  Anterior
                </Button>
                <span>
                  {offset + 1}–{Math.min(offset + 25, page.total)} de {page.total}
                </span>
                <Button
                  variant="outline"
                  disabled={offset + 25 >= page.total}
                  onClick={() => change({ offset: offset + 25 })}
                >
                  Próxima
                  <ChevronRight />
                </Button>
              </div>
            )}
          </div>
        )}
      </section>
      {alerts.data?.items.length ? (
        <details className="rounded-xl border bg-card p-3 text-sm">
          <summary className="cursor-pointer font-medium">{alerts.data.items.length} avisos da unidade</summary>
          {Array.from(new Set(alerts.data.items.map((a) => a.message))).map((m) => (
            <p key={m} className="mt-1 text-muted-foreground">
              {m}
            </p>
          ))}
        </details>
      ) : null}
      <SupplyError error={alerts.error} />
      {selected && (
        <DeskPanel
          {...selected}
          onUpdate={reload}
          onClose={() => {
            setSelected(undefined);
            requestAnimationFrame(() => last.current?.focus({ preventScroll: true }));
          }}
        />
      )}
    </div>
  );
}
