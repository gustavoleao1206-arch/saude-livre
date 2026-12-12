"use client";
import { useCallback, useMemo, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "./states";
import { ProblemError, problemFieldErrors, problemMessage } from "@/lib/api/problem";
import {
  StockPage,
  useStock,
  useSupplies,
  useLoad,
  useCursor,
  allPages,
  selectClass,
  dateLabel,
  dateTime,
} from "../shared";
import {
  defaultPeriod,
  permissionsAt,
  queryFor,
  readFilters,
  saveFilters,
  useAuditSearch,
  validateFilters,
  type Filters,
  type FilterErrors,
} from "./filters";
import { MovementTable, number } from "./movements";
import "./print.css";

function Loading() {
  return (
    <div role="status" aria-label="Carregando histórico" className="space-y-3">
      <Skeleton className="h-8 w-2/3 motion-reduce:animate-none" />
      <Skeleton className="h-36 w-full motion-reduce:animate-none" />
    </div>
  );
}
export function StockAuditPage() {
  return (
    <div className="stock-audit min-w-0">
      <StockPage title="Histórico das movimentações">
        <AuditLocation />
      </StockPage>
    </div>
  );
}
function AuditLocation() {
  const search = useAuditSearch();
  const { session } = useStock();
  const [now] = useState(() => new Date());
  if (search === null) return <Loading />;
  return <Audit key={search} initial={readFilters(search, session.activeUnitId, session.units, now)} now={now} />;
}
function Audit({ initial, now }: { initial: Filters; now: Date }) {
  const { stock, session, timezone } = useStock();
  const { catalog } = useSupplies();
  const units = useMemo(
    () => session.units.filter((unit) => permissionsAt(session, unit).includes("stock.read")),
    [session],
  );
  const [draft, setDraft] = useState(initial);
  const [errors, setErrors] = useState<FilterErrors>(() => validateFilters(initial, units));
  const [exportError, setExportError] = useState<unknown>();
  const [exporting, setExporting] = useState(false);
  const exportPending = useRef(false);
  const [downloaded, setDownloaded] = useState(false);
  const [printedAt, setPrintedAt] = useState<string>();
  const valid = Object.keys(validateFilters(initial, units)).length === 0;
  const query = useMemo(() => queryFor(initial), [initial]);
  const list = useCursor(
    useCallback(
      (cursor?: string) =>
        valid
          ? stock.auditMovements({ ...query, cursor, limit: 50 })
          : Promise.resolve({ items: [] as C.StockAuditMovement[], nextCursor: null }),
      [stock, query, valid],
    ),
  );
  const vaccines = useLoad(useCallback(() => allPages((cursor) => catalog.listVaccines({ cursor })), [catalog]));
  const lotUnit = units.some((u) => u.id === draft.unitId) ? draft.unitId : undefined;
  const lots = useLoad(
    useCallback(
      () =>
        lotUnit
          ? allPages(async (cursor) => {
              const page = await stock.balances({ unitId: lotUnit, includeEmpty: "true", cursor });
              return { ...page, items: page.items.map((balance) => balance.lot) };
            })
          : Promise.resolve([]),
      [stock, lotUnit],
    ),
  );
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const canExport = units.some((unit) => permissionsAt(session, unit).includes("reports.export"));
  const exportHere =
    canExport &&
    (initial.unitId === "0" ||
      units.some((unit) => unit.id === initial.unitId && permissionsAt(session, unit).includes("reports.export")));
  const validationError =
    list.error instanceof ProblemError && list.error.code === "validation_failed" ? list.error : undefined;
  const apiErrors: FilterErrors = {};
  if (!dirty)
    for (const field of problemFieldErrors(validationError)) apiErrors[field.path as keyof Filters] = field.message;
  const fieldErrors = { ...apiErrors, ...errors };
  function change(field: keyof Filters, value: string) {
    setErrors({});
    setDraft((previous) => {
      const next = { ...previous, [field]: value };
      if (field === "unitId" || field === "vaccineId") next.lotId = "";
      if (field === "unitId") {
        const oldTimezone = session.units.find((u) => u.id === previous.unitId)?.timezone ?? timezone;
        const oldPeriod = defaultPeriod(oldTimezone, now);
        if (previous.from === oldPeriod.from && previous.to === oldPeriod.to)
          Object.assign(next, defaultPeriod(session.units.find((u) => u.id === value)?.timezone ?? timezone, now));
      }
      return next;
    });
  }
  function field(name: keyof Filters, label: string, options?: Record<string, string>, disabled = false) {
    const error = fieldErrors[name];
    const id = `audit-${name}`;
    return (
      <div className="min-w-0 space-y-2">
        <label htmlFor={id} className="text-sm font-medium">
          {label}
        </label>
        {options ? (
          <select
            id={id}
            className={selectClass}
            value={draft[name]}
            onChange={(event) => change(name, event.target.value)}
            disabled={disabled}
            aria-invalid={!!error}
            aria-describedby={error ? `${id}-error` : undefined}
          >
            {!Object.hasOwn(options, draft[name]) && <option value={draft[name]}>Seleção indisponível</option>}
            {Object.entries(options).map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </select>
        ) : (
          <Input
            id={id}
            type="date"
            required
            value={draft[name]}
            onChange={(event) => change(name, event.target.value)}
            aria-invalid={!!error}
            aria-describedby={`${error ? `${id}-error ` : ""}audit-period-help`}
          />
        )}
        {error && (
          <p id={`${id}-error`} className="text-sm text-danger" role="alert">
            {error}
          </p>
        )}
      </div>
    );
  }
  async function download() {
    if (exportPending.current || !exportHere || !valid || dirty) return;
    exportPending.current = true;
    setExporting(true);
    setExportError(undefined);
    setDownloaded(false);
    try {
      const file = await stock.exportAuditMovements(query);
      const url = URL.createObjectURL(file.blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = file.fileName;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setDownloaded(true);
    } catch (error) {
      setExportError(error);
    } finally {
      exportPending.current = false;
      setExporting(false);
    }
  }
  const selectedUnit = units.find((unit) => unit.id === initial.unitId);
  return (
    <>
      <p className="audit-screen-only text-muted-foreground">
        Cada movimento do estoque com o saldo do lote antes e depois. Os lançamentos não se apagam: correções aparecem
        como estorno.
      </p>
      <form
        method="post"
        noValidate
        className="audit-screen-only surface space-y-4 p-4 sm:p-6"
        onSubmit={(event) => {
          event.preventDefault();
          const nextErrors = validateFilters(draft, units);
          setErrors(nextErrors);
          const first = Object.keys(nextErrors)[0];
          if (first) {
            document.getElementById(`audit-${first}`)?.focus();
            return;
          }
          if (!saveFilters(draft)) list.reload();
          else window.requestAnimationFrame(() => document.getElementById("audit-apply")?.focus());
        }}
      >
        <h2 className="text-lg font-semibold">Filtros</h2>
        <div className="grid min-w-0 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {field("unitId", "Unidade", {
            "0": "Todas as unidades",
            ...Object.fromEntries(units.map((unit) => [unit.id, unit.name])),
          })}
          {field("from", "De")}
          {field("to", "Até")}
          {field("kind", "Tipo de movimento", { "": "Todos", ...C.STOCK_MOVEMENT_KIND_LABELS })}
          {field("vaccineId", "Vacina", {
            "": "Todas",
            ...Object.fromEntries((vaccines.data ?? []).map((vaccine) => [vaccine.id, vaccine.name])),
          })}
          {field(
            "lotId",
            "Lote",
            {
              "": lotUnit ? "Todos" : "Escolha uma unidade",
              ...Object.fromEntries(
                (lots.data ?? [])
                  .filter((lot) => !draft.vaccineId || lot.product.vaccineId === draft.vaccineId)
                  .map((lot) => [lot.id, `${lot.lotNumber} · ${lot.product.vaccineName}`]),
              ),
            },
            !lotUnit || lots.loading,
          )}
          {field("recordedBy", "Registrado por", { "": "Todos", system: "Só o sistema" })}
          <div className="flex items-end">
            <Button id="audit-apply" type="submit">
              Aplicar filtros
            </Button>
          </div>
        </div>
        <p id="audit-period-help" className="text-sm text-muted-foreground">
          Até {C.STOCK_AUDIT_MAX_DAYS} dias, incluindo o início e o fim. Padrão: últimos 30 dias no fuso da unidade. Em
          todas as unidades, cada data é interpretada no fuso da respectiva unidade.
        </p>
        {dirty && (
          <p role="status" className="text-sm">
            Aplique os filtros para atualizar a consulta, o CSV e a impressão.
          </p>
        )}
        {validationError && !dirty && (
          <p role="alert" className="text-sm text-danger">
            {problemMessage(validationError)}
          </p>
        )}
        {(vaccines.loading || lots.loading) && (
          <p role="status" className="text-sm">
            Carregando opções dos filtros…
          </p>
        )}
        {!!vaccines.error && <ErrorState title="Não foi possível carregar as vacinas" onRetry={vaccines.reload} />}
        {!!lots.error && <ErrorState title="Não foi possível carregar os lotes" onRetry={lots.reload} />}
      </form>
      <div className="audit-screen-only space-y-3">
        <div className="flex flex-wrap gap-3">
          {canExport && (
            <Button
              variant="outline"
              disabled={exporting || !exportHere || !valid || dirty || !!validationError}
              onClick={() => void download()}
            >
              {exporting ? "Baixando CSV…" : "Baixar CSV"}
            </Button>
          )}
          <Button
            variant="outline"
            disabled={!valid || dirty || list.busy || !!list.error}
            onClick={() => {
              setPrintedAt(new Date().toISOString());
              window.requestAnimationFrame(() => window.print());
            }}
          >
            Imprimir
          </Button>
        </div>
        {canExport && (
          <p className="text-sm text-muted-foreground">
            O CSV inclui até {number(C.STOCK_AUDIT_EXPORT_MAX_ROWS)} linhas com estes filtros. O download fica
            registrado na auditoria e inclui apenas unidades com permissão para exportar.
          </p>
        )}
        {canExport && !exportHere && <p className="text-sm">Você não tem permissão para exportar nesta unidade.</p>}
        {!!exportError && (
          <p role="alert" className="text-sm text-danger">
            {problemMessage(exportError)}
          </p>
        )}
        {downloaded && (
          <p role="status" className="text-sm">
            Download do CSV iniciado.
          </p>
        )}
      </div>
      {valid && (
        <section className="report-print space-y-4" aria-label="Resultado do histórico">
          <header className="audit-print-header space-y-2">
            <h2 className="text-xl font-semibold">Histórico das movimentações</h2>
            <p>
              {selectedUnit?.name ?? "Todas as unidades"} · {dateLabel(initial.from)} a {dateLabel(initial.to)}
            </p>
            <p>
              Gerado em {dateTime(printedAt ?? now.toISOString(), selectedUnit?.timezone ?? timezone)} (
              {selectedUnit?.timezone ?? timezone})
            </p>
            <p>
              Tipo: {initial.kind ? C.STOCK_MOVEMENT_KIND_LABELS[initial.kind as C.StockMovementKind] : "Todos"} ·
              Vacina: {vaccines.data?.find((v) => v.id === initial.vaccineId)?.name ?? (initial.vaccineId || "Todas")} ·
              Lote: {lots.data?.find((l) => l.id === initial.lotId)?.lotNumber ?? (initial.lotId || "Todos")} ·
              Registrado por: {initial.recordedBy ? "Sistema" : "Todos"}
            </p>
            <p>
              Impressão dos {number(list.items.length)} movimentos carregados
              {list.next ? "; há mais movimentos disponíveis na consulta" : ""}.
            </p>
          </header>
          {list.busy && <Loading />}
          {!!list.error && !validationError && (
            <div className="audit-screen-only">
              <ErrorState onRetry={() => (list.next ? void list.more() : list.reload())} />
            </div>
          )}
          {!list.busy && !list.error && !list.items.length && (
            <p className="rounded-xl border p-8 text-center">Nenhum movimento com estes filtros</p>
          )}
          {!!list.items.length && <MovementTable rows={list.items} units={session.units} />}
          <p role="status" className="text-sm text-muted-foreground">
            {number(list.items.length)} {list.items.length === 1 ? "movimento na tela" : "movimentos na tela"}
            {list.next ? " · Há mais movimentos disponíveis" : ""}.
          </p>
          {list.next && (
            <Button
              className="audit-screen-only"
              variant="outline"
              disabled={list.busy}
              onClick={() => void list.more()}
            >
              Carregar mais
            </Button>
          )}
        </section>
      )}
    </>
  );
}
