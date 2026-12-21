"use client";
import { useEffect, useId, useRef, useState } from "react";
import { useFormContext } from "react-hook-form";
import { CircleCheck, CircleX, Clock3, type LucideIcon } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { problemFieldErrors } from "@/lib/api/problem";
import { saveFiscalFile } from "./data";
import { useFiscal, Modal, SupplyError, dateTime, formatMoney } from "./shared";

/*
 * Nota de teste na Produção Restrita (ADR-0049 §4.11), na aba Integrações. Fica dentro do formulário da configuração, mas
 * não faz parte do "Salvar": usa o que já está salvo e por isso espera as alterações pendentes.
 */

const OUTCOME: Record<C.FiscalNationalTestOutcome, { label: string; icon: LucideIcon; tone: string }> = {
  accepted: { label: "Aceita", icon: CircleCheck, tone: "bg-success-soft text-success" },
  rejected: { label: "Recusada", icon: CircleX, tone: "bg-danger-soft text-danger" },
  unavailable: { label: "Sem resposta", icon: Clock3, tone: "bg-warning-soft text-warning" },
};

/** O que falta do lado do município, pela primeira regra dele na recusa (Anexo I v1.02, regras 173 a 175). */
const MUNICIPALITY: Record<C.FiscalMunicipalityBlockCode, string> = {
  E0037:
    "O município ainda não aderiu ao convênio do emissor nacional. Depois da adesão, a prefeitura ainda precisa ativar o convênio e liberar o emissor para este CNPJ.",
  E0038: "O convênio do município com o emissor nacional existe, mas não está ativo. A prefeitura precisa ativá-lo.",
  E0039: "O município ainda não aceita notas do emissor nacional para este CNPJ.",
};

export function NationalTest({ id, certificateConfigured }: { id: string; certificateConfigured: boolean }) {
  const { api } = useFiscal();
  const {
    formState: { isDirty },
  } = useFormContext();
  const titleId = useId();
  const reasonId = useId();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [result, setResult] = useState<C.FiscalNationalTest | null>(null);
  const answer = useRef<HTMLDivElement>(null);
  const latch = useRef(false);
  const blocked = !certificateConfigured
    ? "Envie antes o certificado A1 deste CNPJ."
    : isDirty
      ? "Salve a configuração antes de testar: o teste usa o que está salvo."
      : "";
  const missing = error ? problemFieldErrors(error) : [];
  // O diálogo devolve o foco ao botão ao fechar; a resposta recebe o foco depois disso.
  useEffect(() => {
    if (!result && !error) return;
    const timer = setTimeout(() => answer.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [result, error]);

  async function send() {
    if (latch.current) return;
    latch.current = true;
    setBusy(true);
    setError(undefined);
    setResult(null);
    try {
      setResult(await api.sendNationalTest(id));
    } catch (e) {
      setError(e);
    } finally {
      latch.current = false;
      setBusy(false);
      setConfirming(false);
    }
  }
  return (
    <section aria-labelledby={titleId} className="min-w-0 space-y-4 border-t pt-5">
      <h3 id={titleId} className="font-semibold">
        Nota de teste
      </h3>
      <p className="text-sm text-muted-foreground">
        Envia ao ambiente de testes do governo (Produção Restrita) uma nota fictícia de{" "}
        {formatMoney(C.FISCAL_NATIONAL_TEST_AMOUNT)}, sem paciente e sem valor fiscal, com a configuração salva e o
        certificado deste CNPJ. Não muda o ambiente nem a emissão automática.
      </p>
      <Button
        type="button"
        variant="outline"
        disabled={Boolean(blocked)}
        aria-describedby={blocked ? reasonId : undefined}
        onClick={() => setConfirming(true)}
      >
        Enviar nota de teste
      </Button>
      {blocked && (
        <p id={reasonId} className="text-sm text-muted-foreground">
          {blocked}
        </p>
      )}
      <div ref={answer} tabIndex={-1} className="min-w-0 space-y-4 empty:hidden">
        {Boolean(error) && <SupplyError error={error} />}
        {missing.length > 0 && (
          <ul aria-label="O que falta" className="list-disc space-y-1 pl-5 text-sm">
            {missing.map((e) => (
              <li key={e.path}>{e.message}</li>
            ))}
          </ul>
        )}
        {result && <Answer result={result} />}
      </div>
      {confirming && (
        <Modal
          title="Enviar nota de teste"
          description="A nota vai para o ambiente de testes do governo, assinada com o certificado deste CNPJ. Não tem valor fiscal e não aparece em Notas emitidas."
          onClose={() => {
            if (!busy) setConfirming(false);
          }}
        >
          <Button type="button" loading={busy} disabled={busy} onClick={() => void send()}>
            Enviar agora
          </Button>
          <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirming(false)}>
            Cancelar
          </Button>
        </Modal>
      )}
    </section>
  );
}

function Answer({ result }: { result: C.FiscalNationalTest }) {
  const { timezone } = useFiscal();
  const { label, icon: Icon, tone } = OUTCOME[result.outcome];
  const facts: [string, string][] = [
    ["Enviada em", dateTime(result.sentAt, timezone)],
    ["Série e número do teste", `${result.series} / ${result.number}`],
    ["Tributos aproximados", result.approximateSource],
    ...(result.accessKey ? ([["Chave de acesso", result.accessKey]] as [string, string][]) : []),
  ];
  return (
    <div role="group" aria-label="Resultado do teste" className="min-w-0 space-y-4 rounded-lg border p-4">
      <p className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-sm font-medium ${tone}`}>
        <Icon aria-hidden className="size-4" />
        {label}
      </p>
      {result.outcome === "accepted" && (
        <p>O governo aceitou a nota de teste: a configuração e o certificado deste CNPJ estão certos.</p>
      )}
      {result.outcome === "unavailable" && (
        <p>O teste não teve resposta. Isso não diz se a configuração está certa: tente de novo mais tarde.</p>
      )}
      {result.municipalityBlocked && (
        <p>
          {MUNICIPALITY[C.fiscalMunicipalityBlock(result.errors) ?? "E0039"]} A recusa não aponta erro na configuração,
          mas outras regras só podem ser conferidas depois da liberação. Peça a liberação à prefeitura.
        </p>
      )}
      {result.errors.length > 0 && (
        <ul aria-label="Resposta do governo" className="space-y-3 text-sm">
          {result.errors.map((e, i) => (
            <li key={`${e.code}-${i}`} className="[overflow-wrap:anywhere]">
              <span className="font-medium">{e.code}</span>: {e.message}
              {e.detail && <span className="block text-muted-foreground">{e.detail}</span>}
            </li>
          ))}
        </ul>
      )}
      <dl className="grid min-w-0 gap-4 text-sm sm:grid-cols-2 [&_dd]:mt-1 [&_dd]:[overflow-wrap:anywhere] [&_dt]:text-muted-foreground">
        {facts.map(([term, value]) => (
          <div key={term}>
            <dt>{term}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <Button
        type="button"
        variant="outline"
        onClick={() =>
          saveFiscalFile({
            fileName: `teste-${result.dpsId}.xml`,
            blob: new Blob([result.dpsXml], { type: "application/xml" }),
          })
        }
      >
        Baixar XML do teste
      </Button>
    </div>
  );
}
