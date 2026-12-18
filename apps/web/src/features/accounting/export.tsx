"use client";
import { useEffect, useId, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ProblemError } from "@/lib/api/problem";
import { selectClass } from "@/features/purchases/shared";
import { saveFiscalFile } from "./data";
import { Modal, useFiscal } from "./shared";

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

export function AccountingExport() {
  const { api } = useFiscal();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<C.FiscalExportOptions>();
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>();
  const [legalEntityId, setLegalEntityId] = useState("");
  const [month, setMonth] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [saved, setSaved] = useState(false);
  const latch = useRef(false);
  const request = useRef(0);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      request.current += 1;
    };
  }, []);
  const entity = options?.legalEntities.find((item) => item.id === legalEntityId);
  const monthError = error instanceof ProblemError && error.problem.errors?.some((issue) => issue.path === "month");
  const monthLabel = C.FISCAL_EXPORT_MONTH_PATTERN.test(month)
    ? new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" }).format(
        new Date(`${C.fiscalMonthRange(month).from}T12:00:00Z`),
      )
    : "";

  async function loadOptions() {
    const current = ++request.current;
    setOpen(true);
    setLoading(true);
    setLoadError(undefined);
    setError(undefined);
    setSaved(false);
    setOptions(undefined);
    setLegalEntityId("");
    setMonth("");
    try {
      const data = await api.accountingExportOptions();
      if (!live.current || current !== request.current) return;
      setOptions(data);
      const only = data.legalEntities.length === 1 ? data.legalEntities[0] : undefined;
      setLegalEntityId(only?.id ?? "");
      setMonth(only?.suggestedMonth ?? "");
    } catch (error) {
      if (live.current && current === request.current) setLoadError(error);
    } finally {
      if (live.current && current === request.current) setLoading(false);
    }
  }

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

  const feedback = (
    <>
      <ExportError id={`${id}-error`} error={error} />
      <p role="status" className="text-sm">
        {saved ? "Pacote baixado." : busy ? "Gerando o pacote…" : ""}
      </p>
    </>
  );
  return (
    <div className="min-w-0 space-y-2">
      <Button
        type="button"
        variant="outline"
        aria-haspopup="dialog"
        onClick={() => (busy ? setOpen(true) : void loadOptions())}
      >
        Exportar para o contador
      </Button>
      {!open && feedback}
      {open && (
        <Modal
          title="Exportar para o contador"
          description="Escolha o CNPJ e a competência para baixar o pacote contábil do mês."
          onClose={() => {
            request.current += 1;
            setOpen(false);
          }}
        >
          {loading && <p role="status">Carregando CNPJs…</p>}
          {!!loadError && (
            <div className="space-y-3">
              <ExportError error={loadError} />
              <Button type="button" variant="outline" onClick={() => void loadOptions()}>
                Tentar novamente
              </Button>
            </div>
          )}
          {options?.legalEntities.length === 0 && <p>Nenhum CNPJ cadastrado na rede.</p>}
          {!!options?.legalEntities.length && (
            <form
              method="post"
              className="min-w-0 space-y-4"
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
                {entity && month === entity.latestMonth && (
                  <p>Mês em andamento: o pacote traz os lançamentos até agora.</p>
                )}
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
                O pacote traz o CPF ou o CNPJ do tomador das notas. Envie só ao escritório de contabilidade, por um
                canal seguro.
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
              {feedback}
            </form>
          )}
        </Modal>
      )}
    </div>
  );
}
