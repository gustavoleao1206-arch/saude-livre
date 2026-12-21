"use client";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CalendarClock, ChevronRight, CircleCheck, Bookmark, MapPin, RefreshCw, Search, X } from "lucide-react";
import * as C from "@sl/contracts";
import { useActiveUnit } from "@/lib/session/session-provider";
import { unitsWithPermission } from "@/lib/session/unit-permissions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { dateTime, selectClass, SupplyError, useLoad, useStock } from "../shared";
import { count, day, focusClass, number, useAutoRefresh } from "../center/common";
import { useStockLocation, validId } from "../center/url";
import { groupIssues } from "../workspace/priorities";
import { HomeActions } from "./actions";
import { Attention, draftHref } from "./attention";
import { VaccineDetail } from "./detail";
import { FlagBadge, tones } from "./flags";
import {
  headOfficeOf,
  INDICATORS,
  isIndicator,
  SORTS,
  vaccineRows,
  visibleRows,
  type Indicator,
  type Sort,
  type VaccineRow,
} from "./model";

const indicators = {
  available: { label: "Disponíveis", hint: "livres para uso", Icon: CircleCheck, tone: "success" },
  reserved: { label: "Reservadas", hint: "separadas na agenda", Icon: Bookmark, tone: "info" },
  soon: {
    label: "A vencer em até 30 dias",
    hint: "podem estar entre as outras duas",
    Icon: CalendarClock,
    tone: "warning",
  },
} as const;
/** As colunas da lista no computador; no celular, cada vacina vira um cartão. */
const columns = "sm:grid-cols-[minmax(0,2.2fr)_6.5rem_6.5rem_8rem_minmax(0,1.6fr)_1.25rem]";

export function StockHomePage() {
  const { session, stock, unitId: active, timezone, can } = useStock();
  const { params, update } = useStockLocation();
  const { setActiveUnit, pending } = useActiveUnit();
  const chosen = params.get("unidade");
  const unit = chosen === "0" ? undefined : (validId(chosen) ?? active);
  const [origin, setOrigin] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const data = useLoad(
    useCallback(async () => {
      const result = await stock.center({ unitId: unit, periodDays: "90", detail: "workspace" });
      const w = result.workspace;
      const seen = w
        ? w.lots.reduce((n, b) => n + b.physical, 0) + w.pending.reduce((n, b) => n + b.doses, 0)
        : undefined;
      if (seen !== result.kpis.quantity.physical)
        throw new Error("A posição mudou durante a leitura. Atualize para conferir.");
      return result;
    }, [stock, unit]),
  );
  const alerts = useLoad(useCallback(() => stock.alerts({ unitId: unit }), [stock, unit]));
  const drafts = useLoad(
    useCallback(async () => {
      const units = unit ? [unit] : unitsWithPermission(session, "stock.read").map((u) => u.id);
      const pages = await Promise.all(units.map((unitId) => stock.receiptDrafts({ unitId })));
      return pages.flatMap((p) => p.items).sort((a, b) => b.updated.at.localeCompare(a.updated.at));
    }, [stock, unit, session]),
  );
  const { reload } = data,
    { reload: reloadAlerts } = alerts,
    { reload: reloadDrafts } = drafts;
  const refresh = useCallback(() => {
    reload();
    reloadAlerts();
    reloadDrafts();
  }, [reload, reloadAlerts, reloadDrafts]);
  useAutoRefresh(refresh);
  // A unidade ativa mudou no topo do sistema: a escolha feita aqui para outra unidade deixa de valer.
  useEffect(() => {
    const reset = () => {
      const next = new URL(window.location.href);
      next.searchParams.delete("unidade");
      window.history.replaceState(null, "", next.pathname + next.search);
      window.dispatchEvent(new Event("stock-center-navigation"));
    };
    window.addEventListener("unit-did-change", reset);
    return () => window.removeEventListener("unit-did-change", reset);
  }, []);

  const result = data.data;
  const w = result?.workspace;
  const rows = useMemo(() => (result ? vaccineRows(result) : []), [result]);
  const issues = useMemo(
    () => (w ? groupIssues(w, alerts.data?.items ?? [], result.scope.financial) : []),
    [w, alerts.data, result],
  );
  const units = w?.units ?? unitsWithPermission(session, "stock.read");
  const zone = session.units.find((u) => u.id === unit)?.timezone ?? timezone;
  const raw = params.get("filtro");
  const filter = isIndicator(raw) ? raw : null;
  const search = params.get("busca") ?? "";
  const rawSort = params.get("ordem") ?? "";
  const sort: Sort = Object.hasOwn(SORTS, rawSort) ? (rawSort as Sort) : "nome";
  const { stocked, empty } = visibleRows(rows, filter, search, sort);
  const selected = rows.find((r) => r.id === open);
  const totals: Record<Indicator, number> = {
    available: result?.kpis.quantity.available ?? 0,
    reserved: result?.kpis.quantity.reserved ?? 0,
    soon: rows.reduce((n, r) => n + r.soon, 0),
  };
  const unknown = rows.reduce((n, r) => n + r.lines.reduce((s, l) => s + l.unknown, 0), 0);
  function change(id: string) {
    if (id === "0" || id === active) update({ unidade: id === "0" ? "0" : undefined });
    else void setActiveUnit(id);
  }
  const show = (row: VaccineRow, from: HTMLElement) => {
    trigger.current = from;
    setOpen(row.id);
  };
  return (
    <div className="min-w-0 space-y-3 sm:space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold tracking-tight text-primary sm:text-2xl">Estoque de vacinas</h1>
        <HomeActions unit={unit} selectOrigin={() => setOrigin("")} />
      </header>
      <div className="flex flex-wrap gap-2">
        <label className="flex min-w-0 grow items-center gap-2 rounded-lg border bg-card px-3 focus-within:ring-2 focus-within:ring-ring sm:max-w-64">
          <MapPin className="size-4 shrink-0 text-primary" aria-hidden="true" />
          <select
            aria-label="Unidade do estoque"
            value={unit ?? "0"}
            disabled={pending}
            onChange={(e) => change(e.target.value)}
            className="h-10 w-full min-w-0 bg-card text-sm font-medium outline-none"
          >
            {(units.length > 1 || !unit) && <option value="0">Todas as unidades</option>}
            {units.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-0 flex-1 basis-60 items-center gap-2 rounded-lg border bg-card px-3 focus-within:ring-2 focus-within:ring-ring">
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <input
            type="search"
            aria-label="Pesquisar no estoque por vacina, apresentação, fabricante, lote ou código"
            value={search}
            onChange={(e) => update({ busca: e.target.value }, true)}
            placeholder="Vacina, fabricante, lote ou código"
            className="h-10 w-full min-w-0 bg-transparent text-sm outline-none"
          />
        </label>
      </div>
      <SupplyError error={data.error} reload={reload} />
      {data.error !== undefined && result && (
        <p role="status" className="text-sm">
          Atualização indisponível. Exibindo a última consulta bem-sucedida.
        </p>
      )}
      {!result && data.loading && (
        <div role="status" className="space-y-3">
          <span className="sr-only">Consultando saldos</span>
          <div className="h-16 animate-pulse rounded-xl bg-muted motion-reduce:animate-none" />
          <div className="h-64 animate-pulse rounded-xl bg-muted motion-reduce:animate-none" />
        </div>
      )}
      {result && w && (
        <>
          <div
            role="group"
            aria-label="Indicadores"
            className="grid grid-cols-3 divide-x overflow-hidden rounded-xl border bg-card"
          >
            {INDICATORS.map((key) => {
              const { label, hint, Icon, tone } = indicators[key];
              const on = filter === key;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={on}
                  onClick={() => update({ filtro: on ? undefined : key })}
                  className={`flex min-w-0 cursor-pointer items-center gap-3 px-3 py-2.5 text-left focus-visible:-outline-offset-2 sm:px-4 ${focusClass} ${on ? "bg-brand-100 dark:bg-brand-950" : "hover:bg-muted"}`}
                >
                  <span className={`hidden size-9 shrink-0 place-items-center rounded-lg sm:grid ${tones[tone]}`}>
                    <Icon className="size-4.5" aria-hidden="true" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-xs font-medium text-muted-foreground">{label}</span>
                    <span className="block text-xl font-bold tabular-nums sm:text-2xl">{number(totals[key])}</span>
                    <span className="hidden truncate text-xs text-muted-foreground lg:block">{hint}</span>
                  </span>
                </button>
              );
            })}
          </div>
          {unknown > 0 && (filter === "soon" || unknown === result.kpis.quantity.physical) && (
            <p className="text-xs text-muted-foreground">
              {count(unknown, "dose sem validade informada", "doses sem validade informada")}: não entram no aviso de
              vencimento.
            </p>
          )}
          <SupplyError error={alerts.error} reload={reloadAlerts} />
          <Attention
            w={w}
            unit={unit}
            issues={issues}
            drafts={{ items: drafts.data ?? [], loading: drafts.loading, error: drafts.error, reload: reloadDrafts }}
          />
          <section aria-label="Vacinas" className="overflow-hidden rounded-xl border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 sm:px-4">
              <p role="status" className="text-sm font-semibold">
                {count(stocked.length, "vacina com saldo", "vacinas com saldo")}
              </p>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                {(filter || search) && (
                  <Button size="sm" variant="ghost" onClick={() => update({ filtro: undefined, busca: undefined })}>
                    <X />
                    Limpar {filter && search ? "filtro e busca" : filter ? "filtro" : "busca"}
                  </Button>
                )}
                <label className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">Ordem</span>
                  <select
                    value={sort}
                    onChange={(e) => update({ ordem: e.target.value === "nome" ? undefined : e.target.value }, true)}
                    className="h-8 rounded-md border bg-card px-2 text-sm"
                  >
                    {Object.entries(SORTS).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  onClick={refresh}
                  aria-label="Atualizar estoque"
                  title="Atualizar estoque"
                >
                  <RefreshCw className={data.loading ? "animate-spin motion-reduce:animate-none" : ""} />
                </Button>
              </div>
            </div>
            {stocked.length > 0 && (
              <>
                <div
                  aria-hidden="true"
                  className={`hidden gap-3 border-b bg-muted/50 px-4 py-2 text-xs font-semibold text-muted-foreground sm:grid ${columns}`}
                >
                  <span>Vacina</span>
                  <span className="text-right">Disponíveis</span>
                  <span className="text-right">Reservadas</span>
                  <span>Próxima validade</span>
                  <span>Situação</span>
                </div>
                <ul className="divide-y">
                  {stocked.map((row) => (
                    <VaccineLine key={row.id} row={row} open={show} />
                  ))}
                </ul>
              </>
            )}
            {stocked.length === 0 && (
              <NothingHere
                everywhere={!unit}
                filtered={!!(filter || search)}
                inEmpty={empty.length > 0 && !!search}
                next={
                  <NextStep
                    unit={unit}
                    active={active}
                    draft={drafts.data?.find((d) => d.canResume && d.unitId === active)}
                    pending={result.kpis.quantity.pendingRegistration}
                    transit={result.kpis.quantity.inTransit}
                    headOffice={headOfficeOf(session.units, unit)}
                    can={can}
                    selectOrigin={() => setOrigin("")}
                  />
                }
              />
            )}
            {!filter && empty.length > 0 && <EmptyVaccines key={search} rows={empty} expanded={!!search} open={show} />}
          </section>
          <p className="text-xs text-muted-foreground">
            Saldo de {dateTime(result.scope.generatedAt, zone)}.{" "}
            <Link
              className="font-medium text-link hover:underline"
              href={`/estoque?painel=indicadores&unidade=${unit ?? "0"}`}
            >
              Custos, consumo e indicadores
            </Link>
          </p>
          {selected && (
            <VaccineDetail
              row={selected}
              result={result}
              unit={unit}
              search={search}
              close={() => setOpen(null)}
              focus={trigger}
            />
          )}
        </>
      )}
      <Dialog open={origin !== null} onOpenChange={(v) => !v && setOrigin(null)}>
        <DialogContent>
          <DialogTitle>Em qual unidade?</DialogTitle>
          <DialogDescription>
            O lançamento é feito em uma unidade por vez. As opções seguem as suas permissões nela.
          </DialogDescription>
          <select
            aria-label="Unidade do lançamento"
            className={selectClass}
            value={origin ?? ""}
            onChange={(e) => setOrigin(e.target.value)}
          >
            <option value="">Selecione uma unidade</option>
            {units.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
          <Button
            disabled={!origin || pending}
            onClick={() => {
              change(origin!);
              setOrigin(null);
            }}
          >
            Usar {units.find((u) => u.id === origin)?.name ?? "esta unidade"}
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function VaccineLine({ row, open }: { row: VaccineRow; open: (row: VaccineRow, from: HTMLElement) => void }) {
  return (
    <li>
      <button
        type="button"
        onClick={(e) => open(row, e.currentTarget)}
        className={`grid w-full cursor-pointer grid-cols-2 items-center gap-x-3 gap-y-1.5 px-3 py-3 text-left hover:bg-muted/60 focus-visible:-outline-offset-2 sm:px-4 sm:py-2.5 ${focusClass} ${columns}`}
      >
        <span className="col-span-2 min-w-0 sm:col-span-1">
          <span className="block font-semibold [overflow-wrap:anywhere]">{row.name}</span>
          {row.presentations.length > 0 && row.physical > 0 && (
            <span className="block truncate text-xs text-muted-foreground">{row.presentations.join(", ")}</span>
          )}
        </span>
        <Amount label="disponíveis" value={row.available} strong />
        <Amount label="reservadas" value={row.reserved} />
        <span className="text-sm tabular-nums max-sm:col-span-2">
          <span className="text-muted-foreground sm:sr-only">Próxima validade: </span>
          {row.next ? day(row.next) : row.physical > 0 ? "Não informada" : "—"}
        </span>
        <span className="flex flex-wrap gap-1 max-sm:col-span-2">
          <span className="sr-only">Situação: </span>
          {row.flags.slice(0, 2).map((flag) => (
            <FlagBadge key={flag.code} flag={flag} />
          ))}
          {row.flags.length > 2 && (
            <span className="self-center text-xs font-medium text-muted-foreground">
              mais {count(row.flags.length - 2, "aviso", "avisos")}
            </span>
          )}
        </span>
        <ChevronRight className="hidden size-4 text-muted-foreground sm:block" aria-hidden="true" />
      </button>
    </li>
  );
}
function Amount({ label, value, strong = false }: { label: string; value: number; strong?: boolean }) {
  return (
    <span className="tabular-nums sm:text-right">
      <span className={strong ? "text-base font-bold" : "text-sm font-medium"}>{number(value)}</span>
      <span className="text-xs text-muted-foreground sm:sr-only"> {label}</span>
    </span>
  );
}
function EmptyVaccines({
  rows,
  expanded,
  open,
}: {
  rows: VaccineRow[];
  expanded: boolean;
  open: (row: VaccineRow, from: HTMLElement) => void;
}) {
  const low = rows.filter((r) => r.belowMinimum).length;
  return (
    <details open={expanded} className="group border-t">
      <summary
        className={`flex cursor-pointer items-center gap-2 px-3 py-3 text-sm font-semibold hover:bg-muted/60 focus-visible:-outline-offset-2 sm:px-4 ${focusClass}`}
      >
        Sem saldo ({rows.length})
        {low > 0 && (
          <FlagBadge
            flag={{ code: "minimum", tone: "danger", label: count(low, "abaixo do mínimo", "abaixo do mínimo") }}
          />
        )}
      </summary>
      <ul className="divide-y border-t">
        {rows.map((row) => (
          <VaccineLine key={row.id} row={row} open={open} />
        ))}
      </ul>
    </details>
  );
}
function NothingHere({
  everywhere,
  filtered,
  inEmpty,
  next,
}: {
  everywhere: boolean;
  filtered: boolean;
  inEmpty: boolean;
  next: ReactNode;
}) {
  if (filtered)
    return (
      <p className="px-4 py-8 text-center text-sm text-muted-foreground">
        {inEmpty ? "Nenhuma dose do que foi buscado. Veja em Sem saldo." : "Nenhuma vacina encontrada com este filtro."}
      </p>
    );
  return (
    <div className="flex flex-col items-center gap-3 px-4 py-8 text-center">
      <p className="font-semibold">{everywhere ? "Nenhuma dose nas unidades" : "Nenhuma dose nesta unidade"}</p>
      {next}
    </div>
  );
}
/** Sem dose nenhuma: uma frase e a próxima ação que a pessoa pode fazer. */
function NextStep({
  unit,
  active,
  draft,
  pending,
  transit,
  headOffice,
  can,
  selectOrigin,
}: {
  unit?: string;
  active: string;
  draft?: C.StockReceiptDraftSummary;
  pending: number;
  transit: number;
  headOffice: string | null;
  can: (code: C.PermissionCode) => boolean;
  selectOrigin: () => void;
}) {
  if (unit !== active)
    return (
      <Button variant="outline" onClick={selectOrigin}>
        Escolher a unidade para lançar
      </Button>
    );
  if (draft)
    return (
      <Step text="Há uma nota em conferência. As doses entram no saldo quando ela for confirmada.">
        <Link href={draftHref(draft.id)}>Continuar conferência</Link>
      </Step>
    );
  if (transit > 0)
    return (
      <Step text={`${count(transit, "dose está a caminho", "doses estão a caminho")} por transferência.`}>
        <Link href="/estoque/transferencias">Conferir transferências</Link>
      </Step>
    );
  if (headOffice && can("stock.transfer.request"))
    return (
      <Step text={`As compras entram pela Matriz (${headOffice}). Peça a transferência das doses.`}>
        <Link href="/estoque/transferencias/pedir">Pedir transferência</Link>
      </Step>
    );
  if (can("stock.receive"))
    return (
      <Step text="Envie o XML, o PDF ou a foto da nota para começar.">
        <Link href="/estoque/recebimentos/novo">Nova entrada</Link>
      </Step>
    );
  return (
    <p className="text-sm text-muted-foreground">
      {pending > 0
        ? "Há doses com cadastro pendente."
        : "As doses aparecem aqui depois do recebimento ou da transferência."}
    </p>
  );
}
function Step({ text, children }: { text: string; children: ReactNode }) {
  return (
    <>
      <p className="max-w-md text-sm text-muted-foreground">{text}</p>
      <Button asChild>{children}</Button>
    </>
  );
}
