"use client";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ProblemError } from "@/lib/api/problem";
import { saveFiscalFile } from "@/features/fiscal/data";
import { useFiscal, useLoad, Section } from "@/features/fiscal/shared";
import { selectClass } from "@/features/purchases/shared";
import {
  AccountingPage,
  initialFilters,
  monthsOf,
  MonthSelect,
  type Scope,
  scopeQuery,
  ScopeSelect,
  Select,
  useAccounting,
} from "./shared";
import { WithContext } from "./with-context";

/** Pacote mensal do contador (ADR-0032), em tela própria desde o ADR-0052. */
export function AccountingExportPage() {
  return (
    <AccountingPage
      title="Exportação contábil"
      description="Pacote mensal e diário em débito e crédito para o escritório de contabilidade"
      permission="fiscal.export"
    >
      <AccountingExport />
      <JournalExport />
    </AccountingPage>
  );
}

function ExportError({ error, id }: { error: unknown; id?: string }) {
  if (!error) return null;
  const problem = error instanceof ProblemError ? error.problem : undefined;
  let message = C.problemCodeInfo(problem?.code ?? "internal_error").message;
  const monthError = problem?.errors?.find((issue) => issue.path === "month");
  if (problem?.code === "validation_failed" && monthError)
    message = monthError.message || "Este mês ainda não começou.";
  if (problem?.code === "fiscal.export_limit_reached" && problem.retryAfterSeconds !== undefined)
    message = `Você atingiu o limite de exportações desta hora. Tente de novo em ${Math.ceil(problem.retryAfterSeconds / 60)} minutos.`;
  return (
    <div
      id={id}
      role="alert"
      className="min-w-0 space-y-2 rounded-lg border border-danger/40 bg-danger-soft p-4 text-sm whitespace-pre-wrap text-danger [overflow-wrap:anywhere]"
    >
      <p>{message}</p>
      {problem?.code === "fiscal.export_too_large" && problem.detail && <p>{problem.detail}</p>}
    </div>
  );
}

function AccountingExport() {
  const { api } = useFiscal();
  const id = useId();
  const state = useLoad(useCallback(() => api.accountingExportOptions(), [api]));
  return (
    <Section title="Pacote do mês">
      {state.loading && <p role="status">Carregando CNPJs…</p>}
      {!!state.error && (
        <div className="space-y-3">
          <ExportError error={state.error} id={`${id}-load`} />
          <Button type="button" variant="outline" onClick={state.reload}>
            Tentar novamente
          </Button>
        </div>
      )}
      {state.data?.legalEntities.length === 0 && <p>Nenhum CNPJ cadastrado na rede.</p>}
      {!!state.data?.legalEntities.length && <ExportForm options={state.data} />}
    </Section>
  );
}

function ExportForm({ options }: { options: C.FiscalExportOptions }) {
  const { api } = useFiscal();
  const id = useId();
  const only = options.legalEntities.length === 1 ? options.legalEntities[0] : undefined;
  const [legalEntityId, setLegalEntityId] = useState(only?.id ?? "");
  const [month, setMonth] = useState<string>(only?.suggestedMonth ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [saved, setSaved] = useState(false);
  const latch = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const entity = options.legalEntities.find((item) => item.id === legalEntityId);
  const monthError = error instanceof ProblemError && error.problem.errors?.some((issue) => issue.path === "month");
  const monthLabel = C.FISCAL_EXPORT_MONTH_PATTERN.test(month)
    ? new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" }).format(
        new Date(`${C.fiscalMonthRange(month).from}T12:00:00Z`),
      )
    : "";

  async function download() {
    if (latch.current || !entity || !month) return;
    latch.current = true;
    setBusy(true);
    setError(undefined);
    setSaved(false);
    try {
      const file = await api.downloadAccountingExport({ legalEntityId, month });
      if (live.current) {
        saveFiscalFile(file);
        setSaved(true);
      }
    } catch (error) {
      if (live.current) setError(error);
    } finally {
      latch.current = false;
      if (live.current) setBusy(false);
    }
  }

  return (
    <form
      method="post"
      className="min-w-0 max-w-3xl space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void download();
      }}
    >
      <label className="grid min-w-0 gap-2 text-sm font-medium">
        CNPJ
        <select
          className={selectClass}
          required
          disabled={busy}
          value={legalEntityId}
          onChange={(event) => {
            const selected = options.legalEntities.find((item) => item.id === event.target.value);
            setLegalEntityId(selected?.id ?? "");
            setMonth(selected?.suggestedMonth ?? "");
            setError(undefined);
            setSaved(false);
          }}
        >
          <option value="">Selecione o CNPJ</option>
          {[...options.legalEntities]
            .sort((a, b) => Number(a.status === "inactive") - Number(b.status === "inactive"))
            .map((item) => (
              <option key={item.id} value={item.id}>
                {item.corporateName} · {C.formatCnpj(item.cnpj)}
                {item.status === "inactive" ? " (inativo)" : ""}
              </option>
            ))}
        </select>
      </label>
      <label className="grid min-w-0 gap-2 text-sm font-medium">
        Mês
        <Input
          type="month"
          required
          min={options.earliestMonth}
          max={entity?.latestMonth}
          disabled={busy || !entity}
          value={month}
          aria-invalid={monthError || undefined}
          aria-describedby={`${id}-month${monthError ? ` ${id}-error` : ""}`}
          onChange={(event) => {
            setMonth(event.target.value);
            setError(undefined);
            setSaved(false);
          }}
        />
      </label>
      <div id={`${id}-month`} className="space-y-2 text-sm">
        {monthLabel && <p>Competência: {monthLabel}</p>}
        {entity && month === entity.latestMonth && <p>Mês em andamento: o pacote traz os lançamentos até agora.</p>}
      </div>
      <section aria-label="O que vai no pacote" className="min-w-0 space-y-2 text-sm [overflow-wrap:anywhere]">
        <h3 className="font-semibold">O que vai no pacote</h3>
        <ul className="list-disc space-y-2 pl-5">
          {C.FISCAL_EXPORT_CONTENTS.map((item) => (
            <li key={item.file}>
              <span className="font-medium">{item.file}</span>: {item.description}
            </li>
          ))}
        </ul>
      </section>
      <p id={`${id}-care`} className="rounded-lg border bg-muted p-3 text-sm">
        O pacote traz o CPF ou o CNPJ do tomador das notas. Envie só ao escritório de contabilidade, por um canal
        seguro.
      </p>
      <Button
        type="submit"
        disabled={busy || !entity || !month}
        loading={busy}
        aria-describedby={`${id}-care`}
        className="h-auto min-h-10 max-w-full whitespace-normal [&_svg]:motion-reduce:animate-none"
      >
        {busy ? "Gerando o pacote…" : "Baixar pacote (.zip)"}
      </Button>
      <ExportError id={`${id}-error`} error={error} />
      <p role="status" className="text-sm">
        {saved ? "Pacote baixado." : busy ? "Gerando o pacote…" : ""}
      </p>
    </form>
  );
}

/** ADR-0056: o diário em débito e crédito, no formato que os programas contábeis importam. */
function JournalExport() {
  const { can } = useAccounting();
  if (!can("accounting.read")) return null;
  return (
    <Section title="Diário em débito e crédito">
      <WithContext>{(context) => <JournalForm context={context} />}</WithContext>
    </Section>
  );
}
const FORMATS = { xlsx: "Excel (.xlsx)", csv: "CSV (.csv)" } as const;
function JournalForm({ context }: { context: C.AccountingContext }) {
  const { api } = useAccounting();
  const [scope, setScope] = useState<Scope>(initialFilters(context).scope);
  // O último mês fechado é o que o contador espera; sem nenhum, o mês aberto.
  const [month, setMonth] = useState(context.lastClosedMonth ?? context.firstOpenMonth);
  const [format, setFormat] = useState<keyof typeof FORMATS>("xlsx");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [saved, setSaved] = useState(false);
  const latch = useRef(false);
  const changed =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      setError(undefined);
      setSaved(false);
    };
  async function download() {
    if (latch.current) return;
    latch.current = true;
    setBusy(true);
    setError(undefined);
    setSaved(false);
    try {
      saveFiscalFile(await api.downloadJournal({ ...scopeQuery(scope), month, format }));
      setSaved(true);
    } catch (error) {
      setError(error);
    } finally {
      latch.current = false;
      setBusy(false);
    }
  }
  return (
    <form
      method="post"
      className="min-w-0 max-w-3xl space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void download();
      }}
    >
      <p className="text-sm text-muted-foreground">
        Colunas: {C.ACCOUNTING_EXPORT_COLUMNS.join(", ")}. Cada linha tem um débito e um crédito de mesmo valor.
      </p>
      <fieldset disabled={busy} className="grid gap-4 sm:grid-cols-3">
        <legend className="sr-only">O que exportar</legend>
        <ScopeSelect context={context} value={scope} onChange={changed(setScope)} />
        <MonthSelect value={month} months={monthsOf(context)} onChange={changed(setMonth)} />
        <Select label="Formato" value={format} onChange={(value) => changed(setFormat)(value as keyof typeof FORMATS)}>
          {Object.entries(FORMATS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
      </fieldset>
      {month >= context.firstOpenMonth && (
        <p className="text-sm">Mês em aberto: o arquivo sai marcado como provisório.</p>
      )}
      <Button type="submit" loading={busy} disabled={busy}>
        Baixar diário
      </Button>
      <ExportError error={error} />
      <p role="status" className="text-sm">
        {saved ? "Diário baixado." : busy ? "Gerando o diário…" : ""}
      </p>
    </form>
  );
}
