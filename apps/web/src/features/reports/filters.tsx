"use client";
import { useMemo, useState, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { problemFieldErrors, ProblemError, problemFromCode } from "@/lib/api/problem";
import { createReportsData, reportQueryParams } from "./data";
import { controlClass, reportErrorMessage, reportTimeZone, useReportResource } from "./shared";

type Choice = { id: string; name: string };
function ChoiceFilter({
  field,
  state,
  onRetry,
  value,
  set,
  error,
}: {
  field: "vaccineId" | "packageId";
  state: { data?: Choice[]; loading: boolean; error?: unknown };
  onRetry: () => void;
  value: string;
  set: (value: string) => void;
  error?: string;
}) {
  const label = field === "vaccineId" ? "Vacina" : "Pacote";
  return (
    <div className="min-w-0 space-y-2">
      <Field name={field} label={label} error={error}>
        <select
          id={field}
          className={controlClass}
          value={value}
          onChange={(e) => set(e.target.value)}
          aria-invalid={!!error}
          aria-describedby={error ? `${field}-error` : undefined}
        >
          <option value="">{field === "vaccineId" ? "Todas as vacinas" : "Todos os pacotes"}</option>
          {value && !state.data?.some((item) => item.id === value) && (
            <option value={value}>Seleção salva (fora da lista ativa)</option>
          )}
          {state.data?.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </Field>
      <div aria-live="polite" className="text-sm text-muted-foreground">
        {state.loading && `Carregando opções de ${label.toLowerCase()}…`}
        {!!state.error && (
          <>
            <p>{reportErrorMessage(state.error)}</p>
            <Button type="button" variant="outline" onClick={onRetry}>
              Tentar novamente
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
function Field({ name, label, error, children }: { name: string; label: string; error?: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <label htmlFor={name} className="text-sm font-medium">
        {label}
      </label>
      {children}
      {error && (
        <p id={`${name}-error`} className="mt-1 text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
export function ReportFilters({
  code,
  session,
  item,
  query,
  error,
  pending,
  onGenerate,
}: {
  code: C.ReportCode;
  session: C.SessionContext;
  item: C.ReportCatalogItem;
  query: C.ReportQuery;
  error?: unknown;
  pending: boolean;
  onGenerate: (query: C.ReportQuery) => void;
}) {
  const definition = C.REPORT_CATALOG[code];
  const [attempt, setAttempt] = useState(0);
  const needsOptions = definition.filters.some((field) => field === "vaccineId" || field === "packageId");
  const loadOptions = useMemo(() => {
    void attempt;
    // Uma carga compartilhada pelos dois campos, inclusive ao repetir efeitos no StrictMode.
    let request: Promise<C.ReportOptions> | undefined;
    return () =>
      (request ??= needsOptions
        ? createReportsData(session).options()
        : Promise.resolve({ vaccines: [], packages: [] }));
  }, [session, needsOptions, attempt]);
  const options = useReportResource(loadOptions);
  const [draft, setDraft] = useState<C.ReportQuery>(query);
  const [ownError, setOwnError] = useState<unknown>();
  const errors = Object.fromEntries(problemFieldErrors(ownError ?? error).map((e) => [e.path, e.message]));
  const selected = draft.unitIds === undefined ? item.unitIds : draft.unitIds.split(",").filter(Boolean);
  const group = draft.groupBy ?? definition.groups[0]!;
  const timeGroup = C.REPORT_TIME_GROUPS.includes(group);
  const set = (key: keyof C.ReportQuery, value: string) => {
    setOwnError(undefined);
    setDraft((old) => ({
      ...old,
      [key]: value || undefined,
      ...(key === "groupBy" && C.REPORT_TIME_GROUPS.includes(value as C.ReportGroup)
        ? { compare: "none" as const }
        : {}),
    }));
  };
  const setUnits = (ids: string[]) => {
    setOwnError(undefined);
    setDraft((old) => ({ ...old, unitIds: ids.join(",") }));
  };
  const attrs = (key: string) => ({
    "aria-invalid": !!errors[key],
    "aria-describedby": errors[key] ? `${key}-error` : undefined,
  });
  let compared: { from: string; to: string } | null = null;
  if (draft.from && draft.to && C.reportQuerySchema(code).safeParse(draft).success)
    compared = C.reportComparedPeriod(draft.from, draft.to, draft.compare ?? "none");
  const shownFields: readonly string[] = [
    "unitIds",
    "groupBy",
    ...(definition.period === "range" ? ["from", "to"] : definition.period === "as_of" ? ["to"] : []),
    ...(definition.compare ? ["compare"] : []),
    ...definition.filters,
  ];
  return (
    <form
      method="post"
      noValidate
      className="surface min-w-0 space-y-5 p-4 sm:p-5"
      onSubmit={(event) => {
        event.preventDefault();
        try {
          if (!selected.length)
            throw new ProblemError(
              problemFromCode("validation_failed", { errors: [{ path: "unitIds", message: "Selecione a unidade" }] }),
            );
          const next = { ...draft, unitIds: selected.join(",") };
          reportQueryParams(code, next);
          setOwnError(undefined);
          onGenerate(next);
        } catch (caught) {
          setOwnError(caught);
          // Move o foco ao primeiro campo apontado pelo contrato.
          const first = problemFieldErrors(caught)[0]?.path;
          if (first) document.getElementById(first)?.focus();
        }
      }}
    >
      <h2 className="font-semibold">Filtros do relatório</h2>
      <div className="grid min-w-0 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {definition.period === "range" && (
          <>
            <Field name="from" label="De" error={errors.from}>
              <input
                id="from"
                type="date"
                className={controlClass}
                value={draft.from ?? ""}
                onChange={(e) => set("from", e.target.value)}
                {...attrs("from")}
              />
            </Field>
            <Field name="to" label="Até" error={errors.to}>
              <input
                id="to"
                type="date"
                className={controlClass}
                value={draft.to ?? ""}
                onChange={(e) => set("to", e.target.value)}
                {...attrs("to")}
              />
            </Field>
            <p className="self-center text-sm text-muted-foreground">
              Até {C.REPORT_MAX_DAYS} dias, no fuso de cada unidade.
            </p>
          </>
        )}
        {definition.period === "as_of" && (
          <div className="min-w-0">
            <Field name="to" label="Data" error={errors.to}>
              <input
                id="to"
                type="date"
                max={C.localDateTimeOf(new Date(), reportTimeZone(session)).date}
                className={controlClass}
                value={draft.to ?? ""}
                onChange={(e) => set("to", e.target.value)}
                aria-invalid={!!errors.to}
                aria-describedby={["to-help", errors.to ? "to-error" : ""].filter(Boolean).join(" ")}
              />
            </Field>
            <p id="to-help" className="mt-2 text-sm text-muted-foreground">
              A posição é a do fim desse dia, no fuso de cada unidade.
            </p>
          </div>
        )}
        <Field name="groupBy" label="Agrupamento" error={errors.groupBy}>
          <select
            id="groupBy"
            className={controlClass}
            value={group}
            onChange={(e) => set("groupBy", e.target.value)}
            {...attrs("groupBy")}
          >
            {definition.groups.map((value) => (
              <option key={value} value={value}>
                {C.REPORT_GROUP_LABELS[value]}
              </option>
            ))}
          </select>
        </Field>
        {definition.compare && (
          <div className="min-w-0">
            <Field name="compare" label="Comparação" error={errors.compare}>
              <select
                id="compare"
                className={controlClass}
                disabled={timeGroup}
                value={draft.compare ?? "none"}
                onChange={(e) => set("compare", e.target.value)}
                aria-invalid={!!errors.compare}
                aria-describedby={
                  [timeGroup ? "compare-help" : "", errors.compare ? "compare-error" : ""].filter(Boolean).join(" ") ||
                  undefined
                }
              >
                {C.REPORT_COMPARES.map((value) => (
                  <option key={value} value={value}>
                    {C.REPORT_COMPARE_LABELS[value]}
                  </option>
                ))}
              </select>
            </Field>
            {timeGroup && (
              <p id="compare-help" className="mt-2 text-sm text-muted-foreground">
                A comparação vale para os agrupamentos que não são de tempo.
              </p>
            )}
          </div>
        )}
        {definition.filters.map((filter) =>
          filter === "lossReason" ? (
            <Field key={filter} name={filter} label="Motivo da perda" error={errors[filter]}>
              <select
                id={filter}
                className={controlClass}
                value={draft.lossReason ?? ""}
                onChange={(e) => set(filter, e.target.value)}
                {...attrs(filter)}
              >
                <option value="">Todos os motivos</option>
                {C.STOCK_LOSS_REASONS.map((reason) => (
                  <option key={reason} value={reason}>
                    {C.STOCK_LOSS_REASON_LABELS[reason]}
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <ChoiceFilter
              key={filter}
              field={filter}
              state={{ ...options, data: options.data?.[filter === "vaccineId" ? "vaccines" : "packages"] }}
              onRetry={() => setAttempt((v) => v + 1)}
              value={draft[filter] ?? ""}
              set={(value) => set(filter, value)}
              error={errors[filter]}
            />
          ),
        )}
      </div>
      {definition.units === "single" ? (
        <Field name="unitIds" label="Unidade" error={errors.unitIds}>
          <select
            id="unitIds"
            className={controlClass}
            value={selected.length === 1 ? selected[0] : ""}
            onChange={(e) => setUnits([e.target.value])}
            {...attrs("unitIds")}
          >
            <option value="">Selecione uma unidade</option>
            {item.unitIds.map((id) => (
              <option key={id} value={id}>
                {session.units.find((u) => u.id === id)?.name ?? "Unidade indisponível"}
              </option>
            ))}
          </select>
        </Field>
      ) : (
        <fieldset id="unitIds" tabIndex={-1} className="min-w-0 space-y-3" {...attrs("unitIds")}>
          <legend className="text-sm font-medium">Unidades</legend>
          <label className="flex min-h-8 items-center gap-3 text-sm">
            <input
              type="checkbox"
              className="size-6 shrink-0 accent-primary"
              checked={item.unitIds.length > 0 && item.unitIds.every((id) => selected.includes(id))}
              onChange={(e) => setUnits(e.target.checked ? item.unitIds : [])}
            />
            Todas as minhas unidades
          </label>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {item.unitIds.map((id) => (
              <label key={id} className="flex min-h-8 items-center gap-3 text-sm">
                <input
                  type="checkbox"
                  className="size-6 shrink-0 accent-primary"
                  checked={selected.includes(id)}
                  onChange={(e) =>
                    setUnits(e.target.checked ? [...selected, id] : selected.filter((value) => value !== id))
                  }
                />
                {session.units.find((u) => u.id === id)?.name ?? "Unidade indisponível"}
              </label>
            ))}
          </div>
          {errors.unitIds && (
            <p id="unitIds-error" className="text-sm text-danger">
              {errors.unitIds}
            </p>
          )}
        </fieldset>
      )}
      {compared && (
        <p role="status" className="text-sm">
          Período comparado: {C.reportDateLabel(compared.from)} a {C.reportDateLabel(compared.to)}
        </p>
      )}
      <div aria-live="polite">
        {!!ownError && (
          <p role="alert" className="text-sm text-danger">
            {reportErrorMessage(ownError)}
          </p>
        )}
        {Object.entries(errors)
          .filter(([key]) => !shownFields.includes(key))
          .map(([key, message]) => (
            <p key={key} className="text-sm text-danger">
              {message}
            </p>
          ))}
      </div>
      <Button type="submit" disabled={pending}>
        {pending ? "Gerando relatório…" : "Gerar relatório"}
      </Button>
    </form>
  );
}
