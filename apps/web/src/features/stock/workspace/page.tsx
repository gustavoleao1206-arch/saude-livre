"use client";
import Link from "next/link";
import { useCallback, useMemo, useState, useEffect } from "react";
import {
  ClipboardList as ClipboardIcon,
  Boxes,
  CircleCheck,
  Clock3,
  CalendarClock,
  MapPin,
  RefreshCw,
  Search,
  Wallet,
  LockKeyhole,
  Truck,
  ArrowRight,
} from "lucide-react";
import * as C from "@sl/contracts";
import { useActiveUnit } from "@/lib/session/session-provider";
import { unitsWithPermission } from "@/lib/session/unit-permissions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { useStock, SupplyError, useLoad, dateTime, dateLabel, selectClass } from "../shared";
import { useAutoRefresh, count, number, money } from "../center/common";
import { useStockLocation, validId } from "../center/url";
import { colors, labels, linesOf, type FilterName, type Line } from "./model";
import { Actions } from "./actions";
import { groupIssues, Priorities } from "./priorities";
import { PositionTable } from "./table";

export function StockWorkspacePage() {
  const { session, stock, unitId: active, timezone } = useStock();
  const url = useStockLocation();
  const { setActiveUnit, pending } = useActiveUnit();
  const { params, update } = url;
  const selected = params.get("unidade");
  const unit = selected === "0" ? undefined : (validId(selected) ?? active);
  const periodDays = C.StockCenterPeriodSchema.safeParse(params.get("periodo")).data ?? "90";
  const [choose, setChoose] = useState(false);
  const [origin, setOrigin] = useState("");
  const data = useLoad(
    useCallback(async () => {
      const result = await stock.center({ unitId: unit, periodDays, detail: "workspace" });
      const w = result.workspace;
      if (
        !w ||
        w.lots.reduce((a, b) => a + b.physical, 0) + w.pending.reduce((a, b) => a + b.doses, 0) !==
          result.kpis.quantity.physical
      )
        throw new Error("A posição mudou durante a leitura. Atualize para conferir.");
      return result;
    }, [stock, unit, periodDays]),
  );
  const alerts = useLoad(useCallback(() => stock.alerts({ unitId: unit }), [stock, unit]));
  const routines = useLoad(useCallback(() => stock.routines(), [stock]));
  const { reload } = data,
    { reload: reloadAlerts } = alerts,
    { reload: reloadRoutines } = routines;
  const refresh = useCallback(() => {
    reload();
    reloadAlerts();
    reloadRoutines();
  }, [reload, reloadAlerts, reloadRoutines]);
  useAutoRefresh(refresh);
  const result = data.data;
  const w = result?.workspace;
  const units = w?.units ?? unitsWithPermission(session, "stock.read");
  const unitLabel = units.find((u) => u.id === unit)?.name;
  const zone = session.units.find((u) => u.id === unit)?.timezone ?? timezone;
  const financial = result?.scope.financial === true;
  const rows = useMemo(() => (result ? linesOf(result) : []), [result]);
  const groups = useMemo(
    () => (w ? groupIssues(w, alerts.data?.items ?? [], financial) : []),
    [w, alerts.data, financial],
  );
  const raw = params.get("filtro") ?? "";
  const filter: FilterName =
    Object.hasOwn(labels, raw) && (financial || !["cost", "missing"].includes(raw)) ? (raw as FilterName) : "all";
  const search = params.get("busca") ?? "";
  const last = routines.data?.items
    .map((r) => r.lastSuccessAt)
    .filter((v): v is string => !!v)
    .sort()
    .at(-1);
  const scope = unit ?? "0";
  const selectOrigin = () => {
    setOrigin("");
    setChoose(true);
  };
  useEffect(() => {
    const resetScope = () => {
      const next = new URL(window.location.href);
      next.searchParams.delete("unidade");
      next.searchParams.delete("pagina");
      window.history.replaceState(null, "", next.pathname + next.search);
      window.dispatchEvent(new Event("stock-center-navigation"));
    };
    window.addEventListener("unit-did-change", resetScope);
    return () => window.removeEventListener("unit-did-change", resetScope);
  }, []);
  function change(id: string) {
    if (id === "0" || id === active) update({ unidade: id === "0" ? "0" : undefined, pagina: undefined });
    else void setActiveUnit(id);
  }
  const setFilter = (next: FilterName) =>
    update({ filtro: filter === next || next === "all" ? undefined : next, pagina: undefined });
  return (
    <div className="min-w-0 space-y-2.5 sm:space-y-4 max-sm:flex max-sm:flex-col [&_summary]:cursor-pointer [&_button:enabled]:cursor-pointer">
      <header className="flex flex-wrap items-center justify-between gap-2 sm:gap-3">
        <h1 className="text-xl font-bold tracking-tight sm:text-[28px]">Estoque de vacinas</h1>
        <Actions unit={unit} selectOrigin={selectOrigin} />
      </header>
      <div className="flex flex-wrap gap-2">
        <label className="flex min-w-0 grow items-center gap-2 rounded-lg border bg-card px-3 sm:max-w-64">
          <MapPin className="size-4 shrink-0 text-primary" />
          <select
            aria-label="Unidade do estoque"
            value={scope}
            disabled={pending}
            onChange={(e) => change(e.target.value)}
            className="h-10 w-full min-w-0 bg-card text-sm font-medium"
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
          <Search className="size-4 shrink-0 text-muted-foreground" />
          <input
            type="search"
            aria-label="Pesquisar no estoque"
            value={search}
            onChange={(e) => update({ busca: e.target.value, pagina: undefined }, true)}
            placeholder="Vacina, apresentação, fabricante, lote ou código"
            className="h-10 w-full min-w-0 text-sm outline-none"
          />
        </label>
        <Button
          size="icon"
          variant="outline"
          onClick={refresh}
          aria-label="Atualizar estoque"
          title="Atualizar estoque"
        >
          <RefreshCw className={data.loading ? "animate-spin motion-reduce:animate-none" : ""} />
        </Button>
      </div>
      {unit && unit !== active && unitLabel && (
        <button className="text-sm text-link underline" onClick={() => change(unit)}>
          Ativar {unitLabel} para registrar movimentações
        </button>
      )}
      <SupplyError error={data.error} reload={reload} />
      {data.error && result ? (
        <p role="status">Atualização indisponível. Exibindo a última consulta bem-sucedida.</p>
      ) : null}
      {!result && data.loading && (
        <div role="status" className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <span className="sr-only">Consultando saldos</span>
          {Array.from({ length: 5 }, (_, i) => (
            <div key={i} className="h-32 animate-pulse rounded-xl bg-muted motion-reduce:animate-none" />
          ))}
        </div>
      )}
      {result && w && (
        <>
          <Metrics result={result} rows={rows} filter={filter} setFilter={setFilter} />
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-xs text-muted-foreground max-sm:order-last">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="inline-flex items-center gap-1.5">
                <Clock3 className="size-3.5" />
                Saldo atualizado em {dateTime(result.scope.generatedAt, zone)}
              </span>
              <Link href="/estoque/rotinas" className="hover:underline">
                Última rotina ·{" "}
                {routines.error
                  ? "Falha na consulta"
                  : last
                    ? dateTime(last, zone)
                    : routines.loading
                      ? "Consultando…"
                      : "Sem execução"}
              </Link>
            </div>
            <Link
              href="/estoque/transferencias"
              className="inline-flex items-center gap-1.5 font-medium text-link hover:underline"
            >
              <Truck className="size-4" />
              {number(result.kpis.quantity.inTransit)} em trânsito
            </Link>
          </div>
          <SupplyError error={alerts.error} reload={reloadAlerts} />
          <Priorities groups={groups} w={w} unit={unit} />
          <PositionTable
            key={scope}
            result={result}
            rows={rows}
            unit={unit}
            filter={filter}
            search={search}
            setFilter={setFilter}
            selectOrigin={selectOrigin}
          />
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <label className="flex flex-wrap items-center gap-2">
              Análise de consumo
              <select
                value={periodDays}
                onChange={(e) => update({ periodo: e.target.value })}
                className="rounded-md border bg-card p-2"
              >
                {C.STOCK_CENTER_PERIODS.map((d) => (
                  <option key={d} value={d}>
                    {d} dias
                  </option>
                ))}
              </select>
              {dateLabel(result.scope.from)} a {dateLabel(result.scope.to)}
            </label>
            <Link
              href={"/estoque?painel=indicadores&unidade=" + scope + "&periodo=" + periodDays}
              className="inline-flex items-center gap-1 py-2 font-semibold text-link hover:underline"
            >
              Resumo diário e indicadores
              <ArrowRight className="size-4" />
            </Link>
          </div>
        </>
      )}
      <Dialog open={choose} onOpenChange={setChoose}>
        <DialogContent>
          <DialogTitle>Selecione a unidade de origem</DialogTitle>
          <DialogDescription>
            Confirme onde o lançamento será feito. As ações serão atualizadas conforme suas permissões nessa unidade.
          </DialogDescription>
          <select
            aria-label="Unidade de origem"
            className={selectClass}
            value={origin}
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
              change(origin);
              setChoose(false);
            }}
          >
            Ativar {units.find((u) => u.id === origin)?.name ?? "unidade"}
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Metrics({
  result,
  rows,
  filter,
  setFilter,
}: {
  result: C.StockCenter;
  rows: Line[];
  filter: FilterName;
  setFilter: (f: FilterName) => void;
}) {
  const q = result.kpis.quantity,
    m = result.scope.financial ? result.kpis.money : null;
  const unknown = rows.reduce((sum, r) => sum + r.unknown, 0),
    soon = rows.reduce((sum, r) => sum + r.soon, 0);
  const none = !!q.physical && unknown === q.physical;
  const partial = m?.unknownCostDoses ?? 0;
  const metrics = [
    {
      id: "physical",
      label: "Doses físicas",
      value: number(q.physical),
      hint: count(result.kpis.quantity.vaccines, "vacina ativa", "vacinas ativas"),
      Icon: Boxes,
      tone: "info",
    },
    {
      id: "available",
      label: "Disponíveis",
      value: number(q.available),
      hint: count(q.reserved, "reservada", "reservadas"),
      Icon: CircleCheck,
      tone: "success",
    },
    {
      id: "pending",
      label: "Cadastro pendente",
      value: number(q.pendingRegistration),
      hint: count(new Set(rows.filter((r) => r.pending).map((r) => r.vaccine)).size, "vacina", "vacinas"),
      Icon: ClipboardIcon,
      tone: "warning",
    },
    {
      id: none ? "unknown" : "soon",
      label: "A vencer em 30 dias",
      value: none ? "A verificar" : number(soon),
      hint: unknown ? number(unknown) + " sem validade" : "Inclui hoje",
      Icon: CalendarClock,
      tone: none ? "muted" : soon ? "orange" : "info",
    },
    m
      ? {
          id: "cost",
          label: "Capital a custo",
          value: partial && partial === q.physical ? "A verificar" : money(m.costValue),
          hint: partial ? "Parcial" : "Custo conhecido",
          Icon: Wallet,
          tone: "violet",
        }
      : {
          id: "reserved",
          label: "Reservadas",
          value: number(q.reserved),
          hint: "Vinculadas",
          Icon: LockKeyhole,
          tone: "info",
        },
  ] as const satisfies readonly {
    id: FilterName;
    label: string;
    value: string;
    hint: string;
    Icon: typeof Boxes;
    tone: keyof typeof colors;
  }[];
  return (
    <section aria-label="Indicadores" className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5 xl:gap-3">
      {metrics.map(({ id, Icon, tone, label, hint, value }, i) => {
        const extra =
          id === "cost" && partial
            ? ["missing", number(partial) + " sem custo"]
            : id === "soon" && unknown
              ? ["unknown", hint]
              : null;
        const target = id === "cost" && q.physical === partial && partial ? "missing" : id;
        return (
          <div
            key={id}
            className={
              "relative flex min-w-0 flex-col rounded-xl border bg-card px-2.5 py-1.5 sm:px-3.5 sm:py-3 transition-colors hover:border-primary/60 " +
              (filter === target ? "border-primary ring-1 ring-primary " : "") +
              (i === 4 ? "col-span-2 max-sm:flex-row max-sm:items-center max-sm:gap-2 xl:col-span-1" : "")
            }
          >
            <button
              onClick={() => setFilter(target)}
              aria-pressed={filter === target}
              className="group flex flex-1 flex-col text-left after:absolute after:inset-0 after:rounded-xl"
            >
              <div className="flex w-full items-center justify-between gap-1 text-[13px] font-medium text-muted-foreground">
                {label}
                <span className={"hidden size-7 shrink-0 sm:grid place-items-center rounded-lg " + colors[tone]}>
                  <Icon className="size-4" />
                </span>
              </div>
              <strong
                className={
                  "tracking-tight sm:mt-1.5 tabular-nums " +
                  (value.length > 6 ? "text-base sm:text-xl sm:leading-9" : "text-xl sm:text-[28px] sm:leading-9")
                }
              >
                {value}
              </strong>
            </button>
            <div className="sm:mt-1 flex min-h-4 flex-wrap gap-1 text-xs text-muted-foreground">
              {!extra || id === "cost" ? hint : null}
              {extra && (
                <button
                  className="relative z-10 text-link underline underline-offset-2"
                  onClick={() => setFilter(extra[0] as FilterName)}
                >
                  {extra[1]}
                </button>
              )}
            </div>
          </div>
        );
      })}
    </section>
  );
}
